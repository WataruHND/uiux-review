// evaluate.mjs — 測定値(measure.mjs)から、人が読める「指摘」と「良い点」を作る。LLM は使わず、ルールだけで決める。
// 指摘: { id, area('UI'|'UX'|'アクセシビリティ'), severity('high'|'mid'|'low'), title, why, evidence, examples[], fixedBy[] }
// 重要度は「困る人の多さ × 直せなさ」の目安であり、売上や離脱への影響を予測したものではない。

const AXE_HANDLED = new Set(['color-contrast', 'label', 'image-alt', 'link-name', 'button-name', 'html-has-lang', 'html-lang-valid']);
const ex = (list, n = 3) => list.slice(0, n).map((x) => x.name || x.text).filter(Boolean);

export function evaluate(scan) {
  const m = scan.desktop.measure;
  const mm = scan.mobile?.measure ?? null;
  const findings = [];
  const good = [];
  const add = (f) => findings.push(f);

  // ── 読みやすさ ──
  if (m.lowContrast.length) {
    const min = Math.min(...m.lowContrast.map((x) => x.ratio));
    add({ id: 'contrast', area: 'UI', severity: m.lowContrast.length >= 5 || min < 3 ? 'high' : 'mid', title: '背景に対して読みにくい文字がある',
      why: '文字と背景の明るさの差が小さく、小さな画面や明るい場所、視力が弱い人には読めません。補足や注意書きに多く、読み飛ばされやすい箇所です。',
      evidence: `${m.lowContrast.length} か所(最も低いもので ${min}:1。基準は通常の文字で 4.5:1)`, examples: ex(m.lowContrast), fixedBy: ['A', 'B', 'C'] });
  } else good.push('文字と背景の明るさの差が、すべて基準(4.5:1)を満たしている');
  if (m.tiny.length) add({ id: 'tiny', area: 'UI', severity: 'low', title: '小さすぎる文字がある', why: '12px 未満の文字は、読むのに負担がかかります。', evidence: `${m.tiny.length} か所(最小 ${Math.min(...m.tiny.map((x) => x.fs))}px)`, examples: ex(m.tiny), fixedBy: ['A', 'B', 'C'] });
  if (m.longLines.length) add({ id: 'longlines', area: 'UI', severity: 'low', title: '1 行が長すぎる文章がある', why: '行が長いと、次の行の頭を目で探しにくく、読み続けるのが疲れます(目安: 全角 45 字・半角 90 字)。', evidence: `${m.longLines.length} か所(最大 ${Math.max(...m.longLines.map((x) => x.chars))} 字相当)`, examples: ex(m.longLines), fixedBy: ['C'] });

  // ── 操作のしやすさ ──
  if (m.fake.length) add({ id: 'fake', area: 'UX', severity: m.fake.length >= 3 ? 'high' : 'mid', title: 'リンクに見えるが、操作できない文字がある',
    why: '<a> なのに行き先(href)がないため、キーボードで移動できず、スクリーンリーダーでも「リンク」と伝わりません。押せるように見えて反応しない、という体験にもなります。',
    evidence: `${m.fake.length} か所`, examples: ex(m.fake), fixedBy: ['A', 'B', 'C'], note: '行き先が分からないため、案では仮の行き先(#)を付けて「操作できる状態」を見せています。実際の行き先は事業側で決める必要があります。' });
  else good.push('リンクにはすべて行き先がある');
  if (m.small.length) add({ id: 'small', area: 'UX', severity: m.small.length >= 6 ? 'mid' : 'low', title: '押しにくい小さな操作部品がある', why: '指やマウスで狙いにくく、押し間違えの原因になります(目安: 縦横 44px 以上)。', evidence: `${m.small.length} か所(例: ${m.small[0].w}×${m.small[0].h}px)`, examples: ex(m.small), fixedBy: ['A', 'B', 'C'] });
  else if (m.interactive) good.push('操作部品はすべて 44px 以上で押しやすい');
  if (m.focus) {
    if (m.interactive > 0 && m.focus.reachable === 0) add({ id: 'kbd', area: 'アクセシビリティ', severity: 'high', title: 'キーボード(Tab)でどこにも移動できない', why: 'マウスを使えない人は、このページを操作できません。', evidence: '操作できる部品が 0 件', examples: [], fixedBy: ['A', 'B', 'C'] });
    else if (m.focus.noIndicator > 0) add({ id: 'focus', area: 'アクセシビリティ', severity: 'mid', title: 'キーボードで移動したとき、今どこにいるか分からない', why: '選択中の部品に枠などの目印がなく、キーボード操作の人が迷います。', evidence: `Tab で移動した ${m.focus.reachable} か所中 ${m.focus.noIndicator} か所で目印なし`, examples: [], fixedBy: ['A', 'B', 'C'] });
    else if (m.focus.reachable > 0) good.push('キーボードで移動したとき、目印(枠)が出る');
  }
  if (m.noLabel.length) add({ id: 'label', area: 'アクセシビリティ', severity: 'high', title: '入力欄に名前(ラベル)がない', why: '何を入力する欄かが、スクリーンリーダーで伝わりません。placeholder だけでは入力すると消えます。', evidence: `${m.noLabel.length} か所`, examples: ex(m.noLabel), fixedBy: ['A', 'B', 'C'] });

  // ── 主要な行動(CTA) ──
  const cta = m.cta;
  if (!cta.length) add({ id: 'cta-none', area: 'UX', severity: 'low', title: '主要な行動ボタンが見つからない', why: '「申し込む」「問い合わせる」などの次の一手が、語句から判定できませんでした(語彙による判定のため、見落としの可能性があります)。', evidence: '該当する語を持つボタン/リンク: 0 件', examples: [], fixedBy: [] });
  else {
    const best = cta.find((c) => c.above) ?? cta[0];
    if (!best.above) add({ id: 'cta-fold', area: 'UX', severity: 'mid', title: '最初の画面に、次の行動が出ていない', why: `「${best.text}」が最初の画面の外(約 ${best.top}px の位置)にあります。スクロールしない人には次の一手が見えません。`, evidence: `最初の画面の高さ ${m.vh}px に対し、${best.top}px`, examples: [best.text], fixedBy: ['B'] });
    if (!best.filled) add({ id: 'cta-flat', area: 'UI', severity: 'mid', title: '主要な行動が、ボタンとして目立たない', why: `「${best.text}」が文字だけ、または周りと同じ見た目で、他のリンクと区別がつきません。`, evidence: `背景の塗りなし(${best.w}×${best.h}px)`, examples: [best.text], fixedBy: ['B'] });
    else good.push(`主要な行動「${best.text}」は、ボタンとして目立っている`);
    if (best.above && best.filled) good.push(`主要な行動「${best.text}」が最初の画面に出ている`);
  }
  if (m.navCount > 9) add({ id: 'nav', area: 'UX', severity: 'low', title: 'ナビゲーションの項目が多い', why: '選択肢が多いと、探す負担が増えます(目安: 7±2)。', evidence: `${m.navCount} 項目`, examples: [], fixedBy: [] });

  // ── 構造 ──
  if (m.h1 !== 1) add({ id: 'h1', area: 'アクセシビリティ', severity: 'low', title: m.h1 === 0 ? 'ページの主見出し(h1)がない' : 'ページの主見出し(h1)が複数ある', why: 'スクリーンリーダーや検索エンジンが、ページの主題を判断しにくくなります。', evidence: `h1 が ${m.h1} 個`, examples: [], fixedBy: [] });
  else good.push('ページの主見出し(h1)が 1 つだけある');
  if (m.headingSkips) add({ id: 'heading-skip', area: 'アクセシビリティ', severity: 'low', title: '見出しの階層が飛んでいる', why: 'h2 の次に h4 が来るなど、構造が分かりにくくなります。', evidence: `${m.headingSkips} 回`, examples: [], fixedBy: [] });
  if (!m.hasLang) add({ id: 'lang', area: 'アクセシビリティ', severity: 'low', title: 'ページの言語(lang)が未指定', why: '読み上げの発音が合わなくなります。', evidence: '<html lang> なし', examples: [], fixedBy: [] });
  if (!m.hasViewport) add({ id: 'viewport', area: 'UX', severity: 'mid', title: 'スマホ向けの表示設定(viewport)がない', why: 'スマホで、PC 向けの画面が縮小されて表示されます。', evidence: 'meta viewport なし', examples: [], fixedBy: [] });
  if (m.noAlt.length) add({ id: 'alt', area: 'アクセシビリティ', severity: 'mid', title: '画像に代替テキスト(alt)がない', why: '画像の意味が、スクリーンリーダーで伝わりません。', evidence: `${m.noAlt.length} 枚`, examples: ex(m.noAlt), fixedBy: [] });
  else good.push('画像の代替テキストに欠けがない(もしくは画像がない)');

  // axe が見つけた、上記以外の重大な違反
  for (const v of (m.axe ?? []).filter((a) => ['critical', 'serious'].includes(a.impact) && !AXE_HANDLED.has(a.id)))
    add({ id: `axe-${v.id}`, area: 'アクセシビリティ', severity: v.impact === 'critical' ? 'high' : 'mid', title: v.help, why: 'axe-core(自動チェッカー)が検出した、支援技術の利用者に影響する問題です。', evidence: `${v.nodes} か所`, examples: [], fixedBy: [] });

  // ── スマホ(あれば) ──
  if (mm) {
    if (mm.overflow > 0) add({ id: 'm-overflow', area: 'UI', severity: 'mid', title: '(スマホ)横にはみ出して、横スクロールが出る', why: '画面からはみ出した部分は、横に動かさないと見えません。', evidence: `${mm.overflow}px はみ出し`, examples: [], fixedBy: [] });
    else good.push('(スマホ)横にはみ出さない');
  }

  // ── 見た目の一貫性(推定。デザインシステムが与えられていないため、ページ内のばらつきで測る) ──
  const d = m.design;
  const drift = [];
  if (d.fontSizes > 7) drift.push(`文字サイズが ${d.fontSizes} 種類`);
  if (d.textColors > 8) drift.push(`文字色が ${d.textColors} 色`);
  if (d.radii > 4) drift.push(`角丸が ${d.radii} 種類`);
  if (d.offGridPct > 50) drift.push(`余白の ${d.offGridPct}% が 4px の倍数でない`);
  if (drift.length) add({ id: 'drift', area: 'UI', severity: 'low', title: '見た目のルールが揃っていない(推定)', why: 'デザインシステムが与えられていないため、ページ内のばらつきから推定しています。サイズや色の種類が多いと、統一感が出にくく、保守も大変です。', evidence: drift.join(' / '), examples: [], fixedBy: [] });
  else good.push(`文字サイズ ${d.fontSizes} 種・文字色 ${d.textColors} 色と、見た目のルールは比較的揃っている`);

  const order = { high: 0, mid: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { findings, good, counts: { high: findings.filter((f) => f.severity === 'high').length, mid: findings.filter((f) => f.severity === 'mid').length, low: findings.filter((f) => f.severity === 'low').length } };
}
