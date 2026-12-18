// 診断対象へ書き込まず、撮影済みの画像だけを入れ替える。
const NARROW = '(max-width: 960px)';
const COPY = {
  '文字色': '文字を読みやすく', '文字サイズ': '文字を大きく', '押しやすい大きさ': '押せる範囲を広げる',
  'ボタンの見た目': 'ボタンを目立たせる', '行の長さと行間': '行の長さと行間を整える', '上の余白': '文章の上に余白を足す',
  'リンクにする': 'リンクとして操作できるようにする', 'ラベルを付ける': '入力欄に名前を付ける',
  '部品の追加': '部品を追加する', '表の見やすさ': '表の行を追いやすく', '折り返し': '横並びを折り返す',
};

export function previewLayout(d, selection) {
  const { all, ids } = selection;
  const mixed = d.compose && !all && ids.size > 0;
  const w = all ? d.w : d.before.w;
  const parts = mixed ? [
    ...d.gaps.map((gap) => ({ y: gap.y, h: gap.h, file: gap.file, alt: '' })),
    ...d.components.map((c) => ({ ...(ids.has(c.id) ? c.after : c.before), y: c.before.y, component: c.id, alt: c.label })),
  ].sort((a, b) => a.y - b.y) : [{ y: 0, h: all ? d.h : d.before.h, file: all ? d.image : d.before.image, alt: all ? '改善後の画面' : '現状の画面' }];
  let y = 0;
  const start = new Map();
  for (const part of parts) { if (part.component) start.set(part.component, y); y += part.h; }
  const marks = d.components.flatMap((c, i) => {
    const applied = all || (mixed && ids.has(c.id));
    const band = applied ? c.after : c.before;
    const field = applied ? 'markerAfter' : 'markerBefore';
    const box = Object.hasOwn(c, field) ? c[field] : { ...band, x: 0, w };
    if (!box) return [];
    const top = (mixed ? start.get(c.id) + box.y - band.y : box.y) / y * 100;
    const middle = (box.x + box.w / 2) / w;
    const side = Math.abs(middle - 0.5) < 0.05 ? (i % 2 ? 'left' : 'right') : middle < 0.5 ? 'left' : 'right';
    return [{ c, n: i + 1, applied, side, top, height: box.h / y * 100, left: box.x / w * 100, width: box.w / w * 100 }];
  });
  return { w, parts, marks };
}

export function canvasView(h, id, d, size, selection, signal) {
  const root = h('div', { class: 'canvas', 'data-size': size });
  const status = h('span', { role: 'status' });
  const bulk = h('button', { class: 'primary canvas-bulk', type: 'button' });
  const shot = h('div', { class: 'shot canvas-shot', role: 'region', 'aria-label': 'サイトのプレビュー', tabindex: '0' });
  const stage = h('div', { class: 'canvas-stage' });
  const images = h('div', { class: 'canvas-images' });
  const outline = h('div', { class: 'canvas-outline', hidden: true, 'aria-hidden': 'true' });
  const pins = h('div', { class: 'canvas-pins' });
  const title = h('h3', { id: 'change-title' });
  const extra = h('span', { class: 'ex' });
  const check = h('input', { type: 'checkbox' });
  const tryLabel = h('label', { class: 'canvas-try' }, check, '試す');
  const whole = h('span', { class: 'ex', text: '一括で試せます' });
  const dismiss = h('button', { class: 'canvas-dismiss', type: 'button', text: '×', 'aria-label': '改善案を閉じる' });
  const panel = h('div', { id: 'change-panel', class: 'canvas-panel', role: 'group', 'aria-labelledby': 'change-title', hidden: true }, title, extra, tryLabel, whole, dismiss);
  const narrow = matchMedia(NARROW);
  const buttons = new Map();
  let marks = new Map(), active = null, locked = false, timeout;
  const tag = (mark) => mark.c.tags[0] ?? mark.c.label;

  function show(mark, lock = false) {
    clearTimeout(timeout);
    active = mark?.c.id ?? null;
    locked = lock;
    for (const [cid, button] of buttons) button.setAttribute('aria-expanded', String(active === cid));
    outline.hidden = panel.hidden = !mark;
    if (!mark) return;
    const { top, height, left, width, side, applied, c } = mark;
    Object.assign(outline.style, { top: `${top}%`, height: `${height}%`, left: `${left}%`, width: `${width}%` });
    panel.style.top = `${top + height / 2}%`;
    panel.dataset.side = side;
    title.textContent = COPY[tag(mark)] ?? tag(mark);
    extra.textContent = c.tags.length > 1 ? c.tags.slice(1).join('・') : '';
    check.checked = applied;
    tryLabel.hidden = !d.compose && !d.singleChange;
    whole.hidden = !tryLabel.hidden;
  }
  function close(restore = false) {
    const button = buttons.get(active);
    show(null);
    if (restore) button?.focus({ preventScroll: true });
  }
  function leave(event) {
    if (locked || event.pointerType !== 'mouse') return;
    clearTimeout(timeout);
    timeout = setTimeout(() => { if (!panel.contains(document.activeElement)) close(); }, 230);
  }
  function dock() {
    if (narrow.matches) root.append(panel); else stage.append(panel);
  }
  function sync() {
    const anchor = buttons.get(active);
    const oldY = anchor?.getBoundingClientRect().top;
    const layout = previewLayout(d, selection);
    marks = new Map(layout.marks.map((mark) => [mark.c.id, mark]));
    images.replaceChildren(...layout.parts.map(({ file, h: height, alt }) => h('img', {
      src: `/files/${id}/${file}`, width: layout.w, height, loading: 'lazy', alt,
    })));
    for (const [cid, button] of buttons) {
      const mark = marks.get(cid);
      button.hidden = !mark;
      if (!mark) continue;
      button.dataset.side = mark.side;
      button.dataset.applied = String(mark.applied);
      button.style.top = `${mark.top + mark.height / 2}%`;
      button.textContent = mark.applied ? '✓' : String(mark.n);
      button.setAttribute('aria-label', `改善${mark.n}：${mark.c.label}${mark.applied ? '（試し中）' : ''}`);
    }
    if (active && !marks.has(active)) { close(); bulk.focus({ preventScroll: true }); }
    else if (active) {
      show(marks.get(active), locked);
      shot.scrollTop += anchor.getBoundingClientRect().top - oldY;
    }
    const count = layout.marks.filter((mark) => mark.applied).length;
    status.textContent = selection.all ? '案全体を試し中' : layout.marks.length ? (count ? `${count}/${layout.marks.length}件を試し中` : `改善ポイント${layout.marks.length}件`) : '現状を表示中';
    bulk.textContent = selection.all ? 'すべて元に戻す' : 'すべて試す';
  }
  for (const c of d.components) {
    const pin = h('button', { class: 'canvas-pin', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'change-panel' });
    pin.addEventListener('pointerenter', (ev) => {
      if (!locked && !narrow.matches && ev.pointerType === 'mouse') show(marks.get(c.id));
    });
    pin.addEventListener('pointerleave', leave);
    pin.addEventListener('click', (ev) => {
      if (active === c.id && locked) { close(); return; }
      show(marks.get(c.id), true);
      if (ev.detail === 0) (tryLabel.hidden ? dismiss : check).focus();
      else if (narrow.matches) panel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    buttons.set(c.id, pin);
    pins.append(pin);
  }
  check.addEventListener('change', () => {
    if (!active) return;
    if (d.singleChange) {
      selection.all = check.checked;
      selection.ids.clear();
      locked = true;
      sync();
      return;
    }
    if (!d.compose) return;
    if (selection.all) d.components.forEach((c) => selection.ids.add(c.id));
    if (check.checked) selection.ids.add(active); else selection.ids.delete(active);
    selection.all = false;
    locked = true;
    sync();
  });
  bulk.addEventListener('click', () => { selection.all = !selection.all; selection.ids.clear(); sync(); });
  panel.addEventListener('pointerenter', () => clearTimeout(timeout));
  panel.addEventListener('pointerleave', leave);
  panel.addEventListener('focusin', () => clearTimeout(timeout));
  dismiss.addEventListener('click', () => close(true));
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && active) { ev.preventDefault(); close(panel.contains(document.activeElement)); }
  }, { signal });
  document.addEventListener('pointerdown', (ev) => {
    if (!root.contains(ev.target) && active) close();
  }, { signal });
  signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
  narrow.addEventListener('change', dock, { signal });
  stage.append(images, outline, pins);
  shot.append(stage);
  root.append(h('div', { class: 'canvas-actions' }, status, bulk), shot);
  dock(); sync();
  return root;
}
