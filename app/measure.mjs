// measure.mjs — 開いているページの「客観指標」を測る。現状と、案を適用した後の両方で同じ関数を使う。
// 各指摘には、要素の ref(data-lens)を付ける。案(ops)はその ref を指して直す。
import { readFileSync } from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const MIN_TARGET = 44;
const CTA_RE = /予約|申込|申し込|登録|購入|カート|問い?合わせ|お問合せ|資料|無料|体験|始め|はじめ|見積|ダウンロード|相談|応募|エントリー|sign\s?up|get started|buy|contact|try|book|apply|subscribe|download|register|join|start|demo|quote|order/i;

// ブラウザ内で実行する静的な測定
function staticMeasure({ minTarget, ctaSrc }) {
  const CTA = new RegExp(ctaSrc, 'i');
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  // a11y ツリーに出ない要素にも ref を付ける(案がその要素を指せるように)。x1, x2, … は perceive の eN と衝突しない
  let extra = document.querySelectorAll('[data-lens^="x"]').length;
  const ref = (e) => { if (!e.getAttribute('data-lens')) e.setAttribute('data-lens', `x${++extra}`); return e.getAttribute('data-lens'); };
  const label = (e) => (e.innerText || e.textContent || e.getAttribute('aria-label') || e.alt || e.placeholder || e.getAttribute('title') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  const rgb = (c) => { const m = c.match(/[\d.]+/g); return m ? { r: +m[0], g: +m[1], b: +m[2], a: m[3] === undefined ? 1 : +m[3] } : null; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const bgOf = (el) => { for (let p = el; p; p = p.parentElement) { const c = rgb(getComputedStyle(p).backgroundColor); if (c && c.a > 0.5) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const vh = innerHeight;

  const lowContrast = [], tiny = [], smallText = [], longLines = [];
  const fontSizes = new Map(), textColors = new Set(), radii = new Set();
  let spacingVals = 0, spacingOff = 0;
  for (const el of document.body.querySelectorAll('*')) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    const rad = parseFloat(cs.borderTopLeftRadius); if (rad > 0) radii.add(Math.round(rad));
    for (const p of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap']) {
      const v = parseFloat(cs[p]); if (!v || Number.isNaN(v) || Math.abs(v - Math.round(v)) > 0.01) continue;
      spacingVals++; if (Math.round(v) % 4 !== 0) spacingOff++;
    }
    if (!hasOwnText(el)) continue;
    const fg = rgb(cs.color); if (!fg || fg.a < 0.5) continue;
    const fs = parseFloat(cs.fontSize);
    fontSizes.set(Math.round(fs), (fontSizes.get(Math.round(fs)) ?? 0) + 1);
    textColors.add(hex(fg));
    const bg = bgOf(el);
    const big = fs >= 24 || (fs >= 18.66 && Number(cs.fontWeight) >= 700);
    const r = ratio(fg, bg);
    if (r < (big ? 3 : 4.5)) lowContrast.push({ ref: ref(el), name: label(el), ratio: +r.toFixed(2), fs, big, ownBg: (rgb(cs.backgroundColor)?.a ?? 0) > 0.5, fg: [fg.r, fg.g, fg.b], bg: [bg.r, bg.g, bg.b] });
    if (fs < 12) tiny.push({ ref: ref(el), name: label(el), fs });
    if (fs < 14 && fs >= 12) smallText.push({ ref: ref(el), name: label(el), fs });
    // 行が長すぎる段落(全角なら 45 字、半角なら 90 字を超える幅)
    if (el.matches('p,li,dd,blockquote') && (el.innerText || '').length > 120) {
      const cjk = /[\u3040-\u30ff\u4e00-\u9fff]/.test(el.innerText);
      const chars = el.getBoundingClientRect().width / (fs * (cjk ? 1 : 0.5));
      if (chars > (cjk ? 45 : 90)) longLines.push({ ref: ref(el), name: label(el), chars: Math.round(chars) });
    }
  }

  const partsAll = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[tabindex]:not([tabindex="-1"])')].filter(vis);
  // WCAG 2.5.8: 文章中のインラインリンクは大きさの対象外
  const inlineInText = (e) => getComputedStyle(e).display === 'inline' && e.parentElement && hasOwnText(e.parentElement) && e.matches('a');
  const small = partsAll.filter((e) => !inlineInText(e)).map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width < minTarget || r.height < minTarget)
    .map(({ e, r }) => { const pp = e.parentElement, pcs = pp ? getComputedStyle(pp) : null;
      return { ref: ref(e), name: label(e), w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(e).display, tag: e.tagName.toLowerCase(),
        parentRef: pp && pcs.display.includes('flex') && pcs.flexWrap === 'nowrap' && pcs.flexDirection.startsWith('row') ? ref(pp) : null }; });
  const fake = [...document.querySelectorAll('a:not([href])')].filter((e) => vis(e) && (e.innerText || '').trim()).map((e) => { const r = e.getBoundingClientRect(); const pp = e.parentElement, pcs = pp ? getComputedStyle(pp) : null;
    return { ref: ref(e), name: label(e), w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(e).display,
      parentRef: pp && pcs.display.includes('flex') && pcs.flexWrap === 'nowrap' && pcs.flexDirection.startsWith('row') ? ref(pp) : null }; });
  const noLabel = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]),select,textarea')].filter(vis)
    .filter((e) => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)) || e.closest('label')))
    .map((e) => ({ ref: ref(e), name: label(e), placeholder: e.getAttribute('placeholder') || '' }));
  const noAlt = [...document.images].filter((i) => vis(i) && !i.hasAttribute('alt')).map((i) => ({ ref: ref(i), name: (i.getAttribute('src') || '').slice(-40) }));

  // 主要な行動ボタンの候補(それらしい語を含むリンク/ボタン)
  const ctaPool = [...new Set([...partsAll, ...[...document.querySelectorAll('a:not([href])')].filter(vis)])];
  const cta = ctaPool.filter((e) => e.matches('a,button,[role=button],input[type=submit]') && CTA.test((e.innerText || e.value || '').trim()) && (e.innerText || e.value || '').trim().length <= 30) // 見えている文字があるものだけ(アイコンやカード全体のリンクは対象外)
    .map((e) => {
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e), p = bgOf(e.parentElement ?? e), own = rgb(cs.backgroundColor);
      const filled = !!own && own.a > 0.5 && ratio(own, p) > 1.3;
      return { ref: ref(e), text: (e.innerText || e.value || '').trim().replace(/\s+/g, ' '), href: e.getAttribute('href') || '', noHref: e.matches('a:not([href])'), above: r.top < vh && r.bottom > 0, filled, w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top + scrollY), bg: own && own.a > 0.5 ? hex(own) : null };
    }).slice(0, 12);

  // 目立つ色(ボタン・リンクの塗り)をアクセントの手がかりにする
  const accents = {};
  for (const e of partsAll) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) { const mx = Math.max(c.r, c.g, c.b), mn = Math.min(c.r, c.g, c.b); if (mx - mn > 40) accents[hex(c)] = (accents[hex(c)] ?? 0) + 1; } }
  const accent = Object.entries(accents).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const root = document.documentElement;
  const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(vis);
  const navLinks = [...document.querySelectorAll('nav a[href], header a[href]')].filter(vis);
  const h1 = document.querySelector('h1');
  const bodyFs = (() => { let best = 0, bn = 0; for (const [k, n] of fontSizes) if (n > bn) { bn = n; best = k; } return best; })();
  return {
    lowContrast: lowContrast.slice(0, 200), tiny: tiny.slice(0, 100), smallText: smallText.slice(0, 200), small: small.slice(0, 200), fake: fake.slice(0, 100), noLabel: noLabel.slice(0, 50), noAlt: noAlt.slice(0, 100), longLines: longLines.slice(0, 60),
    overflow: root.scrollWidth > root.clientWidth ? root.scrollWidth - root.clientWidth : 0,
    interactive: partsAll.length, cta, accent, bodyFs, navCount: navLinks.length,
    h1: heads.filter((h) => h.tagName === 'H1').length, h1Ref: h1 ? ref(h1) : null, h1Bottom: h1 ? Math.round(h1.getBoundingClientRect().bottom + scrollY) : null,
    headingSkips: heads.reduce((n, h, i) => n + (i > 0 && +h.tagName[1] - +heads[i - 1].tagName[1] > 1 ? 1 : 0), 0),
    hasMain: !!document.querySelector('main,[role=main]'), hasLang: !!root.lang, hasViewport: !!document.querySelector('meta[name=viewport]'),
    title: document.title, pageHeight: root.scrollHeight, vh,
    design: { fontSizes: fontSizes.size, textColors: textColors.size, radii: radii.size, offGridPct: spacingVals ? Math.round((spacingOff / spacingVals) * 100) : 0 },
  };
}

// Tab を送り、フォーカスの見た目が分かるかを数える
async function focusScan(page, steps = 14) {
  await page.evaluate(() => document.activeElement?.blur()).catch(() => {});
  const seen = new Set(); let noIndicator = 0;
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return { key: el.tagName + '|' + (el.getAttribute('data-lens') ?? ''), ok: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none' };
    }).catch(() => null);
    if (!r || seen.has(r.key)) break;
    seen.add(r.key); if (!r.ok) noIndicator++;
  }
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); }).catch(() => {});
  return { reachable: seen.size, noIndicator };
}

// axe を走らせ、違反の一覧と「文字色の問題(color-contrast)」を取る。
// 背景色は、スクロール位置や重なり(オーバーレイ・背景画像)を正しく扱える axe の判定を正とする。
// 自前の背景推定は、暗い背景を白と誤認して「読みにくい」と誤検出し、案が逆に悪化させることがあったため、検出には使わない。
async function axeScan(page) {
  try {
    await page.evaluate(axeSource);
    return await Promise.race([
      page.evaluate(async () => {
        const r = await window.axe.run(document, { resultTypes: ['violations'] });
        let extra = document.querySelectorAll('[data-lens^="x"]').length;
        const ref = (e) => { if (!e.getAttribute('data-lens')) e.setAttribute('data-lens', `x${++extra}`); return e.getAttribute('data-lens'); };
        const hexRgb = (h) => (/^#[0-9a-f]{6}/i.test(h ?? '') ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : null);
        const contrast = [];
        for (const v of r.violations.filter((x) => x.id === 'color-contrast'))
          for (const n of v.nodes) {
            const d = n.any?.[0]?.data; const t = n.target?.[0];
            if (!d || typeof t !== 'string') continue;
            const el = document.querySelector(t); const fg = hexRgb(d.fgColor), bg = hexRgb(d.bgColor);
            if (!el || !fg || !bg) continue;
            contrast.push({ ref: ref(el), name: (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40), ratio: +Number(d.contrastRatio).toFixed(2), fs: parseFloat(getComputedStyle(el).fontSize), big: Number(d.expectedContrastRatio) < 4.5, fg, bg });
          }
        return { list: r.violations.map((x) => ({ id: x.id, impact: x.impact, help: x.help, nodes: x.nodes.length })), contrast };
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('axe timeout')), 15000)),
    ]);
  } catch { return null; }
}

export async function measure(page, { axe = true, focus = true } = {}) {
  const s = await page.evaluate(staticMeasure, { minTarget: MIN_TARGET, ctaSrc: CTA_RE.source });
  const f = focus ? await focusScan(page) : null;
  const a = axe ? await axeScan(page) : null;
  // axe が使えたときは、文字色の問題は axe の判定だけを採用する(誤検出で案が悪化するのを防ぐ)。使えなければ、案は文字色に触れない
  s.lowContrast = a ? a.contrast : [];
  s.contrastSource = a ? 'axe' : 'none';
  return { ...s, focus: f, axe: a ? a.list : null, axeNodes: a ? a.list.reduce((n, v) => n + v.nodes, 0) : null };
}

// 画面に出す・比較に使う、数だけの要約
export function summarize(m) {
  return {
    contrast: m.lowContrast.length, small: m.small.length, fake: m.fake.length, noLabel: m.noLabel.length,
    tiny: m.tiny.length, overflow: m.overflow, axe: m.axeNodes, focusMissing: m.focus ? m.focus.noIndicator : null,
  };
}
