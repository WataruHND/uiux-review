// components.mjs — 案が変える「部品」(ナビ・表・ボタンのまとまりなど)を見つけ、現状と改善後を同じ範囲で切り出す。
// 手順: 適用前に planComponents → 現状の切り出し → ops 適用 → boxesOf で改善後の位置を取り直す → 改善後の切り出し
// 部品 = 案が触る要素を含む、意味のあるまとまり(header / nav / footer / section / table など。無ければ幅 40% 以上の囲み)
const MAX_COMPONENTS = 8;
const MAX_CROP_H = 900;   // 1 つの帯の高さの上限
const MAX_Y = 12000;      // 全面撮影の上限と合わせる

/** 適用前に呼ぶ。ops が触る要素ごとに、含む部品を決めて印(data-lens-c)を付ける */
export async function planComponents(page, ops) {
  return page.evaluate(({ ops, max }) => {
    const VW = innerWidth, VH = innerHeight;
    const SEM = 'header,nav,footer,section,article,aside,form,table';
    const q = (ref) => document.querySelector(`[data-lens="${ref}"]`);
    const rect = (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
    const tagsOf = (o) => {
      const t = new Set();
      if (o.op === 'style') {
        const k = Object.keys(o.css ?? {});
        if (k.includes('color')) t.add('文字色');
        if (k.includes('font-size')) t.add('文字サイズ');
        if (k.includes('min-height') || k.includes('min-width')) t.add('押しやすい大きさ');
        if (k.includes('background') || k.includes('background-color') || k.includes('outline')) t.add('ボタンの見た目');
        if (k.includes('padding-block-start')) t.add('上の余白');
        if (k.includes('max-width') || k.includes('line-height')) t.add('行の長さと行間');
        if (k.includes('flex-wrap')) t.add('折り返し');
      } else if (o.op === 'attr') {
        if (o.attrs && 'href' in o.attrs) t.add('リンクにする');
        if (o.attrs && 'aria-label' in o.attrs) t.add('ラベルを付ける');
      } else if (o.op === 'insert') t.add('部品の追加');
      else if (o.op === 'move') t.add('移動');
      else if (o.op === 'text') t.add('文言');
      return t;
    };
    const pick = (el) => {
      for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const r = p.getBoundingClientRect();
        if (r.height > VH * 1.2) break;               // 大きすぎる囲みは部品とみなさない
        if (p.matches(SEM) || (r.width >= VW * 0.4 && r.height >= 40)) return p;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? el : null;
    };
    const touched = new Map(); // 部品の要素 -> タグ集合
    const add = (el, tags) => { const c = pick(el); if (!c) return; const s = touched.get(c) ?? new Set(); tags.forEach((x) => s.add(x)); touched.set(c, s); };
    const globalTags = new Set();
    for (const o of ops) {
      if (o.op === 'css') {
        if (/focus-visible/.test(o.text)) globalTags.add('キーボードの枠(全体)');
        if (/\bth,\s*td|\btable\b/.test(o.text)) document.querySelectorAll('table').forEach((t) => { const r = t.getBoundingClientRect(); if (r.width > 0) add(t, ['表の見やすさ']); });
        continue;
      }
      const el = o.ref && q(o.ref);
      if (el) add(el, tagsOf(o));
    }
    // 入れ子なら、外側の部品にまとめる
    const all = [...touched.keys()];
    const outer = all.filter((a) => !all.some((b) => b !== a && b.contains(a)));
    for (const a of all) if (!outer.includes(a)) { const o = outer.find((b) => b.contains(a)); if (o) a.__merge = o; }
    for (const a of all) if (a.__merge) { const s = touched.get(a.__merge); touched.get(a).forEach((x) => s.add(x)); }
    const label = (c) => {
      const tag = c.tagName.toLowerCase();
      if (tag === 'nav' || c.getAttribute('role') === 'navigation') return 'ナビゲーション';
      if (tag === 'header') return 'ヘッダー';
      if (tag === 'footer') return 'フッター';
      if (tag === 'table') return '表';
      if (tag === 'form') return 'フォーム';
      const links = c.querySelectorAll('a').length, r0 = c.getBoundingClientRect();
      if (links >= 4 && r0.height < 140 && (c.innerText || '').trim().length < links * 24) return r0.top + scrollY < 120 ? 'ヘッダーのナビゲーション' : 'フッターのリンク';
      const hd = c.querySelector('h1,h2,h3,h4,h5,h6');
      const t = (hd?.innerText || c.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 16);
      return t ? `「${t}」のまとまり` : 'ページの一部';
    };
    const picked = outer.map((c) => ({ c, box: rect(c) })).filter((x) => x.box.w > 0 && x.box.h > 0).sort((a, b) => a.box.y - b.box.y).slice(0, max);
    return {
      globalTags: [...globalTags],
      components: picked.map(({ c, box }, i) => { const id = `c${i + 1}`; c.setAttribute('data-lens-c', id); return { id, label: label(c), tags: [...touched.get(c)], box }; }),
    };
  }, { ops, max: MAX_COMPONENTS });
}

/** 印を付けた部品の、いまの位置(適用後に呼ぶ)。無くなっていたら null */
export async function boxesOf(page, ids) {
  return page.evaluate((ids) => Object.fromEntries(ids.map((id) => {
    const e = document.querySelector(`[data-lens-c="${id}"]`);
    if (!e) return [id, null];
    const r = e.getBoundingClientRect();
    return [id, r.width > 0 && r.height > 0 ? { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) } : null];
  })), ids);
}

/** 帯(全幅の部品)を PNG で切り出す。大きすぎる場合は切り詰めず null を返す(切り詰めると入れ替えた結果が嘘になる) */
export async function crop(page, box, maxH = MAX_CROP_H) {
  if (!box || box.w < 1 || box.h < 1 || box.h > maxH || box.y + box.h > MAX_Y) return null;
  return page.screenshot({ fullPage: true, clip: { x: box.x, y: box.y, width: box.w, height: box.h } }).catch(() => null);
}

/**
 * 部品を「全幅の帯」に広げ、縦に重なるものを束ねる。帯は、現状と改善後を入れ替える単位になる。
 * 帯の外(変更のない区間)は、現状の画像から切り出して使う。
 */
export function groupBands(components, pageW) {
  const items = components.map((c) => ({ ids: [c.id], labels: [c.label], tags: new Set(c.tags), y: c.box.y, b: c.box.y + c.box.h })).sort((a, b) => a.y - b.y);
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (last && it.y < last.b) { last.ids.push(...it.ids); last.labels.push(...it.labels); it.tags.forEach((t) => last.tags.add(t)); last.b = Math.max(last.b, it.b); }
    else out.push(it);
  }
  return out.map((g, i) => {
    const labels = [...new Set(g.labels)];
    return { id: `g${i + 1}`, ids: g.ids, label: labels.slice(0, 2).join('・') + (labels.length > 2 ? ` ほか${labels.length - 2}件` : ''), tags: [...g.tags], box: { x: 0, y: g.y, w: pageW, h: g.b - g.y } };
  });
}

/** 改善後の帯の位置(メンバー要素の範囲の和)。取れなければ null */
export function afterBand(group, boxes, pageW) {
  const bs = group.ids.map((id) => boxes[id]);
  if (bs.some((b) => !b)) return null;
  const y = Math.min(...bs.map((b) => b.y)), bot = Math.max(...bs.map((b) => b.y + b.h));
  return { x: 0, y, w: pageW, h: bot - y };
}

/**
 * 帯の入れ替えが成り立つか。成り立つ条件は 2 つ:
 *  1) 帯と帯の間の区間(変更のない部分)の長さが、現状と改善後で同じ
 *  2) 帯どうしの順序が保たれている
 * 区間の長さは、1px のずれも許さない(貼り合わせると、後ろがずれて画素が合わなくなるため)。
 * 帯そのものの高さが変わるのは構わない(組み立てるとき、帯の間の区間は現状のページから切り出して使う)。
 * 最後の区間(最後の帯より下)は、現状と改善後で長さが違ってもよい(ページの下端なので、切るだけで済む)。
 */
export function composable(groups, afters, tol = 0) {
  if (!groups.length || afters.some((a) => !a)) return false;
  let pb = 0, pa = 0;
  for (let i = 0; i < groups.length; i++) {
    const b = groups[i].box, a = afters[i];
    if (a.y < pa - tol) return false;
    if (Math.abs((b.y - pb) - (a.y - pa)) > tol) return false;
    pb = b.y + b.h; pa = a.y + a.h;
  }
  return true;
}

// 帯を差し替える範囲とは別に、枠で示す部品の範囲を撮影座標に収める。
export function markerBox(group, boxes, { w, h }) {
  const visible = group.ids.map((id) => boxes[id]).filter(Boolean).map((b) => ({
    left: Math.max(0, b.x), top: Math.max(0, b.y),
    right: Math.min(w, b.x + b.w), bottom: Math.min(h, b.y + b.h),
  })).filter((b) => b.right > b.left && b.bottom > b.top);
  if (!visible.length) return null;
  const x = Math.min(...visible.map((b) => b.left));
  const y = Math.min(...visible.map((b) => b.top));
  return { x, y, w: Math.max(...visible.map((b) => b.right)) - x, h: Math.max(...visible.map((b) => b.bottom)) - y };
}

export const CROP_MAX_H = MAX_CROP_H;
