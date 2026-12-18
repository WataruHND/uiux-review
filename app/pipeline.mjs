// pipeline.mjs — URL から「現状の読み取り → 評価 → 案の生成 → 各案を実画面に適用 → 撮影 → 指標比較」までを通す。
// 出力は data/<runId>/ に保存する(result.json と画像)。HTML は保存・返却しない。
// PC が主役。スマホは「できれば」で、失敗しても PC の結果は返す。
import { mkdirSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { scan, openPage } from './scan.mjs';
import { perceive } from './perceive.mjs';
import { measure, summarize } from './measure.mjs';
import { applyOps } from './ops.mjs';
import { evaluate } from './evaluate.mjs';
import { propose } from './propose.mjs';
import { evaluateWithLlm } from './llm.mjs';
import { buildReviewProposal, reviewProposals, inspectReviewTarget, sameReviewStyle } from './review-proposals.mjs';
import { planComponents, boxesOf, crop, groupBands, afterBand, composable, markerBox } from './components.mjs';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const MAX_PAGE_HEIGHT = 12000;
const WIDTH = { desktop: 1280, mobile: 390 };

async function shoot(page, size) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  return page.screenshot(h > MAX_PAGE_HEIGHT ? { clip: { x: 0, y: 0, width: WIDTH[size], height: MAX_PAGE_HEIGHT } } : { fullPage: true });
}

// 2 枚の PNG(Buffer)が同じ見た目か、ページ内の canvas で画素比較する
async function sameImage(page, a, b) {
  const enc = (buf) => 'data:image/png;base64,' + buf.toString('base64');
  return page.evaluate(async ([x, y]) => {
    const load = (s) => new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = s; });
    const [A, B] = await Promise.all([load(x), load(y)]);
    if (A.width !== B.width) return false;
    const h = Math.min(A.height, B.height); if (h < 1) return true;
    const px = (I) => { const c = document.createElement('canvas'); c.width = I.width; c.height = h; const g = c.getContext('2d'); g.drawImage(I, 0, 0); return g.getImageData(0, 0, I.width, h).data; };
    const da = px(A), db = px(B); let diff = 0;
    for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 24) diff++;
    return diff / (da.length / 4) < 0.002;
  }, [enc(a), enc(b)]);
}

// ページの大きさ(撮影した画像の大きさと同じ基準。画面側で位置を割合にするために使う)
async function dims(page, size) {
  const d = await page.evaluate(() => ({ w: Math.max(document.documentElement.scrollWidth, innerWidth), h: document.documentElement.scrollHeight }));
  return d.h > MAX_PAGE_HEIGHT ? { w: WIDTH[size], h: MAX_PAGE_HEIGHT } : d;
}

// 案ごとに、ページを開き直して「その場で」読む → 案を作る → 適用する。
// 動的なサイト(カルーセル等)では、開き直すたびに ref の番号がずれるため、別セッションで作った案の ref は使えない。
// 「現状」の画像と指標も同じセッションで取るので、比較は同じページ状態どうしになる。
// 案が変える「部品」ごとに、現状と改善後を同じ範囲で切り出す(画面の部品比較・部品ごとの適用に使う)。
function reviewClip({ box }, { w, h }, action) {
  const pad = action === 'emphasize-button' ? 6 : 0;
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  return { x, y, w: Math.min(w, box.x + box.w + pad) - x, h: Math.min(h, box.y + box.h + pad) - y };
}

async function renderVariant(url, size, candidate, opts) {
  const { ctx, page } = await openPage(url, size, opts);
  try {
    await page.evaluate(async () => { for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 8000); y += 700) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
    await page.waitForTimeout(300);
    const p = await perceive(page);
    const m = await measure(page);
    const fromAi = candidate.source === 'ai';
    const proposal = fromAi ? buildReviewProposal(candidate, { url: page.url(), elements: p.elements })
      : propose({ desktop: { measure: m, elements: p.elements }, mobile: null }).find((x) => x.title === candidate.title);
    if (!proposal) return null;
    const targetRef = fromAi ? proposal.ops[0].ref : null;
    const target = fromAi ? page.locator(`aria-ref=${targetRef}`) : null;
    const css = fromAi ? proposal.ops[0].css : null;
    const inspect = (style = null, baseline = null) => inspectReviewTarget(target, candidate.reviewTarget, targetRef, style, css, baseline);
    const targetBefore = fromAi ? await inspect() : null;
    if (fromAi && !targetBefore) return null;
    const plan = await planComponents(page, proposal.ops);
    const beforeDims = await dims(page, size);
    const beforeShot = await shoot(page, size);
    const targetBeforeShot = fromAi ? await crop(page, reviewClip(targetBefore, beforeDims, candidate.reviewTarget.action)) : null;
    if (fromAi && !targetBeforeShot) return null;
    const groups = groupBands(plan.components, beforeDims.w);
    const beforeCrops = {};
    for (const g of groups) beforeCrops[g.id] = await crop(page, g.box);
    // 帯の間の区間(変更のない部分)は、適用前の現状から切り出しておく。最後の区間(最後の帯より下)も含む
    const gapBoxes = []; { let y = 0; for (const [s, e] of [...groups.map((g) => [g.box.y, g.box.y + g.box.h]), [beforeDims.h, beforeDims.h]]) { if (s - y > 0) gapBoxes.push({ y, h: s - y }); y = e; } }
    const gaps = [];
    for (const gb of gapBoxes) gaps.push({ ...gb, shot: await crop(page, { x: 0, y: gb.y, w: beforeDims.w, h: gb.h }, 12000) });
    if (fromAi && !await inspect(css, targetBefore)) return null;
    const results = fromAi ? [{ ok: true }] : await applyOps(page, proposal.ops);
    await page.waitForTimeout(250);
    const after = await measure(page);
    const targetAfter = fromAi ? await inspect() : null;
    if (fromAi && (!targetAfter || sameReviewStyle(targetBefore, targetAfter))) return null;
    const afterDims = await dims(page, size);
    const afterShot = await shoot(page, size);
    if (fromAi) {
      const targetAfterShot = await crop(page, reviewClip(targetAfter, afterDims, candidate.reviewTarget.action));
      if (!targetAfterShot || targetBeforeShot.equals(targetAfterShot) || !await inspect(null, targetAfter)) return null;
    }
    const boxes = await boxesOf(page, plan.components.map((c) => c.id));
    const afters = groups.map((g) => afterBand(g, boxes, beforeDims.w));
    const afterCrops = {};
    for (const [i, g] of groups.entries()) afterCrops[g.id] = afters[i] ? await crop(page, afters[i]) : null;
    const usable = groups.map((g, i) => ({ g, a: afters[i] })).filter(({ g, a }) => a && beforeCrops[g.id] && afterCrops[g.id]);
    // 帯の入れ替えは、取れなかった帯が 1 つでもあると、ページが組み立てられないので無効にする
    const last = usable.at(-1);
    const tailMatches = last && beforeDims.h - last.g.box.y - last.g.box.h === afterDims.h - last.a.y - last.a.h;
    let compose = !!tailMatches && beforeDims.w === afterDims.w && results.every((op) => op.ok)
      && usable.length === groups.length && composable(groups, afters);
    // 区間(帯の外)が、改善後でも現状と同じ見た目か確かめる。違う区間があれば、貼り合わせた画面が嘘になるので無効にする
    if (compose) {
      let pa = 0; const pairs = [];
      groups.forEach((g, i) => { const a = afters[i]; if (a.y - pa > 0) pairs.push(a.y - pa); pa = a.y + a.h; });
      let yb = 0; const bandB = groups.map((g) => [g.box.y, g.box.y + g.box.h]);
      const segB = []; for (const [s, e] of [...bandB, [beforeDims.h, beforeDims.h]]) { if (s - yb > 0) segB.push({ y: yb, h: s - yb }); yb = e; }
      const segA = []; { let ya = 0; for (const [i, a] of afters.entries()) { if (a.y - ya > 0) segA.push({ y: ya, h: a.y - ya }); ya = a.y + a.h; } if (afterDims.h - ya > 0) segA.push({ y: ya, h: Math.min(afterDims.h - ya, (segB[segB.length - 1]?.h ?? 0)) }); }
      for (let i = 0; i < segB.length; i++) {
        const A = segA[i], B = gaps[i];
        if (!A || !B?.shot) { compose = false; break; }
        const hh = Math.min(A.h, B.h);
        const buf = await crop(page, { x: 0, y: A.y, w: beforeDims.w, h: hh }, 12000);
        if (!buf || !(await sameImage(page, B.shot, buf))) { compose = false; break; }
      }
    }
    if (fromAi && (usable.length !== 1 || beforeShot.equals(afterShot) || !await inspect(null, targetAfter))) return null;
    const beforeBoxes = Object.fromEntries(plan.components.map(({ id, box }) => [id, box]));
    const components = usable.map(({ g, a }) => ({
      id: g.id, label: g.label, tags: g.tags, before: g.box, after: a,
      markerBefore: markerBox(g, beforeBoxes, beforeDims), markerAfter: markerBox(g, boxes, afterDims),
      beforeCrop: beforeCrops[g.id], afterCrop: afterCrops[g.id],
    }));
    return { proposal, results, beforeShot, afterShot, beforeDims, afterDims, globalTags: plan.globalTags, components, compose, gaps: compose ? gaps : [], beforeMetrics: summarize(m), afterMetrics: summarize(after) };
  } finally { await ctx.close(); }
}

// 画面に出す値だけ(要素の細部は返さない)
function compact(m) {
  return { ...summarize(m), interactive: m.interactive, bodyFs: m.bodyFs, accent: m.accent, cta: m.cta.slice(0, 3).map((c) => ({ text: c.text, above: c.above, filled: c.filled })), design: m.design, axeList: (m.axe ?? []).slice(0, 12) };
}

/**
 * @param {string} url 検証済みの URL
 * @param {{onProgress?:(p:{step:string,detail?:string})=>void, guard?:boolean, mobile?:boolean, ai?:{provider:string,apiKey:string}|null}} opts
 */
export async function analyze(url, { onProgress = () => {}, guard = true, mobile = true, ai = null } = {}) {
  const id = randomUUID();
  const dir = path.join(DATA, id);
  mkdirSync(dir, { recursive: true });
  const opts = { guard };

  onProgress({ step: 'read', detail: 'ページを開いて、画面の構造・色・大きさを読んでいます' });
  const sc = await scan(url, { guard, mobile });
  writeFileSync(path.join(dir, 'before-desktop.png'), sc.desktop.screenshot);
  if (sc.mobile) writeFileSync(path.join(dir, 'before-mobile.png'), sc.mobile.screenshot);

  onProgress({ step: 'evaluate', detail: 'UI/UX の問題と、良い点を整理しています' });
  const ev = evaluate(sc);
  let aiResult = null;
  if (ai) {
    onProgress({ step: 'ai', detail: 'AIがレビューしています' });
    aiResult = await evaluateWithLlm(ai, { url: sc.desktop.url, title: sc.desktop.page.title, digest: sc.desktop.digest, ruleFindings: ev.findings });
  }

  onProgress({ step: 'propose', detail: '改善案を作っています' });
  const proposals = [...reviewProposals(aiResult, sc.desktop), ...propose(sc)];
  const variants = [];
  for (const [i, pr] of proposals.entries()) {
    onProgress({ step: 'render', detail: `案 ${pr.id}(${i + 1}/${proposals.length})を実際の画面に当てはめて、撮影しています` });
    const fromAi = pr.source === 'ai';
    const v = { id: pr.id, title: pr.title, tag: pr.tag, summary: pr.summary, changes: pr.changes, fixes: pr.fixes, opCount: pr.ops.length };
    if (fromAi) v.reviewIndex = pr.reviewIndex;
    for (const size of sc.mobile ? ['desktop', 'mobile'] : ['desktop']) {
      try {
        const r = await renderVariant(url, size, pr, opts);
        if (!r) { if (size === 'desktop') v.error = 'この案は、開き直したページでは作れませんでした'; continue; }
        const bad = r.results.filter((x) => !x.ok);
        if (bad.length) console.error(JSON.stringify({ level: 'warn', msg: 'ops failed', variant: pr.id, size, count: bad.length, sample: bad.slice(0, 5).map((x) => ({ op: x.op, ref: x.ref, error: x.error })) }));
        const files = { before: `before-${pr.id}-${size}.png`, image: `after-${pr.id}-${size}.png` };
        writeFileSync(path.join(dir, files.before), r.beforeShot);
        writeFileSync(path.join(dir, files.image), r.afterShot);
        const components = r.components.map((c) => {
          const bf = `c-${pr.id}-${size}-${c.id}-before.png`, af = `c-${pr.id}-${size}-${c.id}-after.png`;
          writeFileSync(path.join(dir, bf), c.beforeCrop); writeFileSync(path.join(dir, af), c.afterCrop);
          return { id: c.id, label: c.label, tags: c.tags, markerBefore: c.markerBefore, markerAfter: c.markerAfter,
            before: { y: c.before.y, h: c.before.h, file: bf }, after: { y: c.after.y, h: c.after.h, file: af } };
        });
        const gaps = r.gaps.map((g, i) => { const f = `g-${pr.id}-${size}-${i}.png`; writeFileSync(path.join(dir, f), g.shot); return { y: g.y, h: g.h, file: f }; });
        // 案が、現状より横はみ出しを増やしたら、その画像は「改善後」として見せない(安全装置)
        if (r.afterMetrics.overflow > r.beforeMetrics.overflow) { console.error(JSON.stringify({ level: 'warn', msg: 'variant worsened overflow', variant: pr.id, size, before: r.beforeMetrics.overflow, after: r.afterMetrics.overflow })); if (size === 'desktop') v.error = '適用すると、横にはみ出して崩れたため、この案は表示しません'; else v.mobileNote = 'スマホ幅では、この案を当てはめると横にはみ出して崩れたため、表示していません'; continue; }
        v[size] = { before: { image: files.before, metrics: r.beforeMetrics, ...r.beforeDims }, image: files.image, ...r.afterDims, metrics: r.afterMetrics, failedOps: bad.length, components, compose: r.compose, singleChange: fromAi, gaps, globalTags: r.globalTags, changes: r.proposal.changes };
        if (size === 'desktop') { v.changes = r.proposal.changes; v.fixes = r.proposal.fixes; v.opCount = r.proposal.ops.length; v.failedOps = bad.length; }
      } catch (e) { console.error('[render]', pr.id, size, e.message); if (size === 'desktop') v.error = 'この案の画面を作れませんでした'; }
    }
    if (!fromAi || v.desktop || v.mobile) variants.push(v);
  }

  const result = {
    id, url: sc.desktop.url, title: sc.desktop.page.title, createdAt: new Date().toISOString(),
    truncated: sc.desktop.truncated,
    before: { desktop: { image: 'before-desktop.png', metrics: compact(sc.desktop.measure) }, mobile: sc.mobile ? { image: 'before-mobile.png', metrics: compact(sc.mobile.measure) } : null },
    findings: ev.findings, good: ev.good, counts: ev.counts, variants, ai: aiResult,
    limits: [
      aiResult?.status === 'ok'
        ? `${aiResult.label}は画面の構造と文言をレビューします。画像は送っていません。試せるAI案は、対象と変更の種類を確認できた案だけです。測定に基づく案も別に表示します。`
        : '指摘と改善案は、測定値と固定のルールから自動で作ったものです(LLM は使っていません)。',
      '文言は変えていません。コピーや情報の並べ替えは、事業側の判断が必要です。',
      '案の効果(申し込みが増えるか等)は予測していません。見た目と、測定できる指標の変化だけを示します。',
    ],
  };
  writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  onProgress({ step: 'done' });
  return result;
}
