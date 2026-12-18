// propose.mjs — 測定値から、ルールで「改善案(ops)」を最大 3 つ作る。LLM は使わない。
// 案は HTML を書き換えず、ref を指す操作の配列(ops.mjs)で表す。文言は変えない(コピーライティングはルールではできない)。
//   A 基本修正    : 読みにくさ・操作できなさ・押しにくさ・キーボード操作を直す(低リスク)
//   B 行動を目立たせる: A + 主要な行動ボタンを、目立つボタンにして最初の画面に出す(CTA が見つかったときだけ)
//   C 読みやすくする  : A + 文字サイズ・行の長さ・表の余白を整える(該当があるときだけ)
// 返す: [{ id, title, tag, summary, changes[], fixes[](指摘 id), ops[] }]

const MAX_OPS = 400;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const expectOf = (name) => { const w = String(name ?? '').replace(/^\[.*?\]\s*/, '').trim().split(/\s+/)[0] ?? ''; return w ? w.slice(0, 12) : undefined; };

// ── 色の計算 ──
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (c, t, k) => c.map((v, i) => v * (1 - k) + t[i] * k);

/** 色相を保ったまま、背景との比が target 以上になるまで黒(または白)へ寄せる */
export function fixColor(fg, bg, target) {
  const dir = ratio([0, 0, 0], bg) >= ratio([255, 255, 255], bg) ? [0, 0, 0] : [255, 255, 255];
  for (let k = 0; k <= 1.0001; k += 0.02) { const c = mix(fg, dir, k); if (ratio(c, bg) >= target) return hex(c); }
  return hex(dir);
}
/** 白文字が 4.5:1 以上になるまで暗くしたアクセント色 */
function buttonColor(accent) {
  const c = (accent?.match(/[0-9a-f]{2}/gi) ?? ['1a', '56', 'db']).map((h) => parseInt(h, 16));
  if (ratio(c, [255, 255, 255]) >= 4.5) return hex(c);
  for (let k = 0.02; k <= 1; k += 0.02) { const d = mix(c, [0, 0, 0], k); if (ratio(d, [255, 255, 255]) >= 4.5) return hex(d); }
  return '#1a56db';
}

// ── A: 基本修正 ──
function basicOps(m) {
  const ops = []; const fixes = []; const changes = [];
  const wrapped = new Set(); // 44px に広げると収まらなくなる横並びの親は、折り返せるようにする
  if (m.lowContrast.length) {
    const seen = new Set();
    for (const x of m.lowContrast) { if (!x.ref || seen.has(x.ref)) continue; seen.add(x.ref); ops.push({ op: 'style', ref: x.ref, expect: expectOf(x.name), css: { color: fixColor(x.fg, x.bg, x.big ? 3 : 4.5) } }); }
    fixes.push('contrast'); changes.push(`読みにくい文字 ${seen.size} か所の色を、元の色味のまま濃く(または薄く)して、基準の 4.5:1 以上にする`);
  }
  if (m.tiny.length) { for (const x of m.tiny) if (x.ref) ops.push({ op: 'style', ref: x.ref, expect: expectOf(x.name), css: { 'font-size': '14px' } }); fixes.push('tiny'); changes.push(`12px 未満の小さな文字 ${m.tiny.length} か所を 14px にする`); }
  if (m.fake.length) {
    for (const x of m.fake) {
      if (!x.ref) continue;
      ops.push({ op: 'attr', ref: x.ref, expect: expectOf(x.name), attrs: { href: '#' } });
      // リンクになると操作部品として数えられるので、小さければ同時に 44px 以上にする
      if ((x.w < 44 || x.h < 44) && x.parentRef && !wrapped.has(x.parentRef)) { wrapped.add(x.parentRef); ops.push({ op: 'style', ref: x.parentRef, css: { 'flex-wrap': 'wrap' } }); }
      if (x.w < 44 || x.h < 44) ops.push({ op: 'style', ref: x.ref, css: { display: x.display === 'block' || x.display === 'flex' ? x.display : 'inline-flex', 'align-items': 'center', 'justify-content': 'center', 'min-height': '44px', 'min-width': '44px', 'box-sizing': 'border-box' } });
    }
    fixes.push('fake'); changes.push(`リンクに見えて操作できない ${m.fake.length} か所を、操作できる状態にする(行き先は仮の「#」。実際の行き先は事業側で決める)`); }
  if (m.small.length) {
    for (const x of m.small) { if (!x.ref) continue;
      if (x.parentRef && !wrapped.has(x.parentRef)) { wrapped.add(x.parentRef); ops.push({ op: 'style', ref: x.parentRef, css: { 'flex-wrap': 'wrap' } }); }
      const inputLike = x.tag === 'input' || x.tag === 'select' || x.tag === 'textarea';
      ops.push({ op: 'style', ref: x.ref, expect: inputLike ? undefined : expectOf(x.name), css: inputLike ? { 'min-height': '44px', 'box-sizing': 'border-box' } : { display: x.display === 'block' || x.display === 'flex' ? x.display : 'inline-flex', 'align-items': 'center', 'justify-content': 'center', 'min-height': '44px', 'min-width': '44px', 'box-sizing': 'border-box' } }); }
    fixes.push('small'); changes.push(`押しにくい小さな操作部品 ${m.small.length} か所を、縦横 44px 以上にする`);
  }
  if (m.noLabel.length) { for (const x of m.noLabel) if (x.ref && (x.placeholder || x.name)) ops.push({ op: 'attr', ref: x.ref, attrs: { 'aria-label': x.placeholder || x.name } }); fixes.push('label'); changes.push(`ラベルのない入力欄 ${m.noLabel.length} か所に、名前(placeholder の文言)を付ける`); }
  // フォーカス: 目印が無いか、そもそも移動先がなかった(fake を直すと移動先が増える)場合に備えて、常に出す
  if (m.focus && (m.focus.noIndicator > 0 || m.fake.length)) {
    const col = buttonColor(m.accent);
    ops.push({ op: 'css', text: `a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[role=button]:focus-visible,[tabindex]:focus-visible{outline:3px solid ${col} !important;outline-offset:2px !important}` });
    fixes.push('focus'); changes.push('キーボードで移動したとき、選択中の部品に枠(目印)を出す');
  }
  return { ops, fixes, changes };
}

// ── B: 行動を目立たせる ──
function ctaOps(m) {
  const best = m.cta.find((c) => c.above) ?? m.cta[0];
  if (!best) return null;
  const needs = !best.filled || !best.above || best.w < 44 || best.h < 44;
  if (!needs) return null;
  const col = buttonColor(m.accent ?? best.bg);
  const style = { background: col, color: '#ffffff', 'font-weight': '700', padding: '12px 28px', 'border-radius': '8px', 'text-decoration': 'none', display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center', 'min-height': '48px', 'box-sizing': 'border-box', border: 'none', 'font-size': '16px' };
  const ops = [{ op: 'style', ref: best.ref, expect: expectOf(best.text), css: style }];
  const changes = [`「${best.text}」を、目立つ塗りのボタンにする(色: ${col}、白文字、${48}px の高さ)`];
  if (best.noHref) ops.unshift({ op: 'attr', ref: best.ref, attrs: { href: '#' } });
  const fixes = ['cta-flat'];
  if (!best.above) {
    const href = best.href && /^(https?:\/\/|\/|#|[\w.-]+(\/|\.html))/i.test(best.href) && !/^\s*javascript:/i.test(best.href) ? best.href : '#';
    const where = m.h1Ref && m.h1Bottom != null && m.h1Bottom < m.vh ? m.h1Ref : null;
    if (where) {
      const css = Object.entries(style).map(([k, v]) => `${k}:${v}`).join(';');
      ops.push({ op: 'insert', ref: where, where: 'after', html: `<p style="margin:16px 0 0"><a href="${esc(href)}" style="${esc(css)}">${esc(best.text)}</a></p>` });
      changes.push(`同じボタンを、最初の画面の見出し(h1)の直下にも置く(現在は約 ${best.top}px の位置で、スクロールしないと見えない)`);
      fixes.push('cta-fold');
    }
  }
  return { ops, changes, fixes };
}

// ── C: 読みやすくする ──
function readableOps(m) {
  const ops = []; const changes = []; const fixes = [];
  if (m.smallText.length) { for (const x of m.smallText) if (x.ref) ops.push({ op: 'style', ref: x.ref, expect: expectOf(x.name), css: { 'font-size': '14px' } }); changes.push(`14px 未満の文字 ${m.smallText.length} か所を 14px にする`); }
  if (m.longLines.length) { for (const x of m.longLines) if (x.ref) ops.push({ op: 'style', ref: x.ref, expect: expectOf(x.name), css: { 'max-width': '40em', 'line-height': '1.8' } }); fixes.push('longlines'); changes.push(`1 行が長すぎる文章 ${m.longLines.length} か所を、読みやすい幅(約 40 字)に収め、行間を広げる`); }
  ops.push({ op: 'css', text: 'table{border-collapse:collapse} th,td{padding:10px 12px !important;line-height:1.6} tbody tr:nth-child(even){background-color:rgba(0,0,0,.035)}' });
  changes.push('表のセルの余白を広げ、1 行おきに薄い地色をつけて、行を追いやすくする');
  return { ops, changes, fixes, usable: m.smallText.length + m.longLines.length > 0 || true };
}

export function propose(scan) {
  const m = scan.desktop.measure;
  const A = basicOps(m);
  const out = [];
  const hasTables = scan.desktop.elements && Object.values(scan.desktop.elements).some((e) => e.role === 'table' || e.tag === 'table');
  if (A.ops.length) out.push({ id: 'A', title: '基本修正', tag: '低リスク', summary: '見た目の骨格は変えず、読みにくさと操作しにくさだけを直す。', changes: A.changes, fixes: A.fixes, ops: A.ops });
  const B = ctaOps(m);
  if (B) out.push({ id: out.length ? 'B' : 'A', title: '主要な行動を目立たせる', tag: '中リスク', summary: '基本修正に加え、次の一手(申し込み・問い合わせなど)をボタンとして目立たせ、最初の画面に出す。', changes: [...(A.ops.length ? ['基本修正(案 A)をすべて含む'] : []), ...B.changes], fixes: [...A.fixes, ...B.fixes], ops: [...A.ops, ...B.ops] });
  const readable = m.smallText.length || m.longLines.length || hasTables;
  if (readable) { const C = readableOps(m); out.push({ id: out.length ? String.fromCharCode(65 + out.length) : 'A', title: '読みやすくする', tag: '中リスク', summary: '基本修正に加え、文字の大きさ・行の長さ・表の見やすさを整える。', changes: [...(A.ops.length ? ['基本修正(案 A)をすべて含む'] : []), ...C.changes], fixes: [...A.fixes, ...C.fixes], ops: [...A.ops, ...C.ops] }); }
  for (const p of out) if (p.ops.length > MAX_OPS) p.ops = p.ops.slice(0, MAX_OPS);
  return out.slice(0, 3);
}
