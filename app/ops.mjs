// ops.mjs — 改善案の中間表現と適用エンジン
// 提案者(LLM)は HTML を書き換えるのではなく、「ref で指した要素にこの操作をする」という配列を出す。
// 操作: style / text / attr / hide / move / insert / css
// 各操作の成否を返す(存在しない ref や危険な HTML は黙って無視せず、失敗として報告する)。

export const OP_TYPES = ['style', 'text', 'attr', 'hide', 'move', 'insert', 'css'];

export async function applyOps(page, ops) {
  return page.evaluate((ops) => {
    const res = [];
    const q = (ref) => document.querySelector(`[data-lens="${ref}"]`);
    const touch = (el) => el.setAttribute('data-lens-touched', '1');
    const unsafe = (h) => /<\s*(script|iframe|object|embed|link|meta)|\son\w+\s*=|javascript:|data:text\/html/i.test(h);
    const WHERE = ['before', 'after', 'append', 'prepend'];
    let n = 0;
    ops.forEach((o, i) => {
      try {
        if (o.op === 'css') {
          if (/@import|url\(\s*['"]?https?:|expression\(/i.test(o.text)) throw new Error('unsafe css');
          const s = document.createElement('style'); s.textContent = o.text; document.head.append(s);
          return res.push({ i, op: o.op, ok: true });
        }
        const el = q(o.ref);
        if (!el) throw new Error(`ref ${o.ref} が存在しない`);
        // ref が指す要素が提案者の想定と違う(ページが変わった等)なら、誤った要素を書き換えずに失敗させる
        const names = [el.innerText, el.textContent, el.getAttribute('aria-label'), el.getAttribute('alt'), el.getAttribute('title'), el.getAttribute('placeholder'), el.value].filter((x) => typeof x === 'string').map((x) => x.replace(/\s+/g, ' ').trim());
        if (o.expect && !names.some((n) => n.includes(o.expect))) throw new Error(`ref ${o.ref} の中身が想定「${o.expect}」と違う`);
        if (o.op === 'style') { for (const [k, v] of Object.entries(o.css)) el.style.setProperty(k, v, 'important'); touch(el); }
        else if (o.op === 'text') { el.textContent = o.text; touch(el); }
        else if (o.op === 'attr') { for (const [k, v] of Object.entries(o.attrs)) { if (/^on/i.test(k)) throw new Error('on* 属性は不可'); el.setAttribute(k, v); } touch(el); }
        else if (o.op === 'hide') { el.style.setProperty('display', 'none', 'important'); }
        else if (o.op === 'move') {
          const t = q(o.to); if (!t) throw new Error(`move 先 ${o.to} が存在しない`);
          if (!WHERE.includes(o.where)) throw new Error(`where は ${WHERE.join('/')}`);
          if (el.contains(t)) throw new Error('自分の子孫には移動できない');
          t[o.where](el); touch(el);
        } else if (o.op === 'insert') {
          if (!WHERE.includes(o.where)) throw new Error(`where は ${WHERE.join('/')}`);
          if (unsafe(o.html)) throw new Error('unsafe html');
          const tpl = document.createElement('template'); tpl.innerHTML = o.html;
          const nodes = [...tpl.content.children];
          if (!nodes.length) throw new Error('html が空');
          nodes.forEach((x) => { x.setAttribute('data-lens', `n${++n}`); touch(x); });
          el[o.where](...nodes);
        } else throw new Error(`未知の op: ${o.op}`);
        res.push({ i, op: o.op, ref: o.ref, ok: true });
      } catch (e) { res.push({ i, op: o.op, ref: o.ref, ok: false, error: e.message }); }
    });
    return res;
  }, ops);
}
