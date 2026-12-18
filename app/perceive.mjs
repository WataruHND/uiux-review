// perceive.mjs — 任意ページの「見え方」を LLM が読める形で取り出す
// 出力: { ai(a11y ツリー, ref 付き), elements(ref → DOM 情報), digest(LLM に渡す要約) }
// ref は Playwright の ariaSnapshot({mode:'ai'}) が付けるもので、同じページを読み直しても同じ番号になる(検証済み)。
// 各要素に data-lens="eN" を付けるので、後続の操作は ref だけで要素を指せる。

const MAX_REFS = 600;

// この関数はブラウザ内で実行する。文脈や適用前の値が変わった場合は書き換えない。
export function readElement(el, { ref, expected, css, properties = [], baseline }) {
  if (expected) {
    const copies = document.querySelectorAll(`[data-lens="${ref}"]`);
    if (location.href !== expected.url || copies.length !== 1 || copies[0] !== el) return null;
  } else {
    el.setAttribute('data-lens', ref);
  }
  const clean = (value) => (value ?? '').trim().replace(/\s+/g, ' ');
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const box = { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) };
  const tag = el.tagName.toLowerCase();
  const text = clean(el.innerText).slice(0, 60);
  const href = el.getAttribute('href');
  const visible = r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  let context;
  if (/^(a|button|p|h[1-6])$/.test(tag)) {
    const path = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      let order = 0;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === node.localName) order++;
      }
      path.push([node.localName, node.id, node.getAttribute('role'), order]);
    }
    const section = el.closest('main,section,article,header,footer,nav,aside,[role=main],[role=region]');
    const heading = section?.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6)');
    const labelledBy = clean(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean)
      .map((id) => clean(document.getElementById(id)?.textContent));
    context = JSON.stringify([path, clean(heading?.textContent).slice(0, 120), el.getAttribute('aria-label'), labelledBy, el.getAttribute('title')]);
  }
  if (expected) {
    const target = expected.target;
    if (!visible || box.y < 0 || box.y + box.h > 12000 || tag !== target.tag || href !== target.href
      || text !== target.text || context !== target.context) return null;
    const style = properties.map((key) => cs.getPropertyValue(key));
    if (baseline && (JSON.stringify(box) !== JSON.stringify(baseline.box)
      || style.some((value, index) => value !== baseline.style[index]))) return null;
    if (css) for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value, 'important');
    return { box, style };
  }
  let bg = null, p = el;
  while (p && !bg) { const c = getComputedStyle(p).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') bg = c; p = p.parentElement; }
  const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const interactive = el.matches('a[href],button,input,select,textarea,[role=button],[tabindex]');
  return {
    tag, own, interactive, text, href: href ?? undefined, ...box,
    fs: parseFloat(cs.fontSize), fw: cs.fontWeight, fg: cs.color, bg: bg ?? 'rgb(255, 255, 255)', display: cs.display,
    visible, context, paddingBlockStart: parseFloat(cs.paddingBlockStart), kids: el.children.length,
  };
}

export async function perceive(page) {
  const ai = await page.ariaSnapshot({ mode: 'ai' });
  const lines = ai.split('\n');
  const roles = new Map(); // ref -> { role, name }
  for (const l of lines) {
    const m = /^\s*- ([\w-]+)(?: "((?:[^"\\]|\\.)*)")?.*?\[ref=(e\d+)\]/.exec(l);
    if (m) roles.set(m[3], { role: m[1], name: m[2] ?? '' });
  }
  const refs = [...roles.keys()].slice(0, MAX_REFS);
  const elements = {};
  for (const ref of refs) {
    const info = await page.locator(`aria-ref=${ref}`).evaluate(readElement, { ref }).catch(() => null);
    if (info) elements[ref] = { ...roles.get(ref), ...info };
  }
  const hex = (c) => { const m = c?.match(/\d+(\.\d+)?/g); return m ? '#' + m.slice(0, 3).map((v) => (+v).toString(16).padStart(2, '0')).join('') : c; };
  // digest: a11y ツリーの各行に、読むのに必要な数値(大きさ・色・位置)だけを足す
  const digest = lines.map((l) => {
    const m = /\[ref=(e\d+)\]/.exec(l);
    const e = m && elements[m[1]];
    if (!e || !(e.own || e.interactive || /^(h\d|img|table|button|input)$/.test(e.tag))) return l;
    return `${l}  ⟨${e.tag} ${e.w}x${e.h}@${e.x},${e.y}${e.own ? ` ${e.fs}px/${e.fw} ${hex(e.fg)} on ${hex(e.bg)}` : ''}⟩`;
  }).join('\n');
  const page_ = await page.evaluate(() => ({ title: document.title, w: innerWidth, h: document.documentElement.scrollHeight, lang: document.documentElement.lang }));
  return { ai, elements, digest, page: page_ };
}
