// app.js — UX Lens の画面。サーバーから返る値(スキャン先サイトの文字列を含む)は、すべて textContent で描画する。innerHTML は使わない。
import { canvasView } from './canvas.js';

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};

const STEPS = [['read', '読む'], ['evaluate', '評価する'], ['ai', 'AIレビュー'], ['propose', '案を作る'], ['render', '画面に当てはめる'], ['done', '完了']];
let useAi = false; // AI を使う解析のときだけ、進捗に「AI の評価」を出す
const SEV = { high: '重要', mid: '中', low: '軽微' };
const LABELS = [
  ['contrast', '読みにくい文字'], ['fake', '操作できない見かけのリンク'], ['small', '44px未満の操作部品'], ['tiny', '12px未満の文字'],
  ['noLabel', 'ラベルのない入力欄'], ['axe', 'アクセシビリティ違反(axe)'], ['focusMissing', 'フォーカス目印なし'],
];

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? '通信に失敗しました');
  return data;
}

function setBusy(busy) { $('go').disabled = busy; $('url').disabled = busy; $('provider').disabled = busy; $('apikey').disabled = busy; document.querySelectorAll('#samples button').forEach((b) => (b.disabled = busy)); }
// 通常診断のキーは入力欄とリクエスト内だけで扱う。
function aiSettings() {
  const provider = $('provider').value;
  const apiKey = $('apikey').value.trim();
  if (!provider) { $('provider').focus(); throw new Error('AI提供元を選んでください'); }
  if (!/^[\x21-\x7e]{8,400}$/.test(apiKey)) {
    $('apikey').focus();
    throw new Error('APIキーを半角8〜400文字で入力してください');
  }
  return { provider, apiKey };
}
function showError(msg) { const e = $('error'); e.textContent = msg; e.classList.toggle('hidden', !msg); }
function showProgress(step, detail) {
  $('progress').classList.remove('hidden');
  const list = STEPS.filter(([k]) => k !== 'ai' || useAi);
  const idx = list.findIndex(([k]) => k === step);
  const steps = $('steps'); steps.replaceChildren(...list.map(([k, label], i) => h('li', { class: i < idx || step === 'done' ? 'done' : i === idx ? 'on' : '', text: label })));
  $('detail').textContent = detail ?? '';
}

async function run(payload, { review = true } = {}) {
  showError('');
  let ai = null;
  try { if (review) ai = aiSettings(); } catch (e) { showError(e.message); return; }
  $('result').classList.add('hidden');
  useAi = !!ai;
  setBusy(true); showProgress('queued', '順番を待っています');
  try {
    const { jobId } = await api('/api/analyze', ai ? { ...payload, ai } : payload);
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const j = await api(`/api/jobs/${jobId}`);
      if (j.status === 'error') throw new Error(j.error);
      if (j.status === 'done') { showProgress('done', ''); render(j.result); return; }
      showProgress(j.step, j.queue > 0 ? `前に ${j.queue} 件の解析があります` : j.detail);
    }
  } catch (e) { $('progress').classList.add('hidden'); showError(e.message); } finally { setBusy(false); }
}

// ── 結果 ──
function metricRow(before, after, size) {
  const items = LABELS.filter(([k]) => before[k] != null && !(after && before[k] === 0 && after[k] === 0)).map(([k, label]) => {
    const b = before[k], a = after ? after[k] : null;
    const cls = a == null || a === b ? '' : a < b ? 'up' : 'down';
    return h('span', { class: cls }, `${label} `, h('b', { text: a == null ? String(b) : `${b} → ${a}` }));
  });
  if (size === 'mobile' && before.overflow != null) items.push(h('span', { class: after && after.overflow !== before.overflow ? (after.overflow < before.overflow ? 'up' : 'down') : '' }, '横にはみ出す幅(px) ', h('b', { text: after ? `${before.overflow} → ${after.overflow}` : String(before.overflow) })));
  return h('div', { class: 'metrics' }, items);
}

const img = (id, f, alt) => h('img', { src: `/files/${id}/${f}`, alt, loading: 'lazy' });

function framed(id, d, which) {
  const file = which === 'after' ? d.image : d.before.image;
  return img(id, file, which === 'after' ? '改善後の画面' : '現状の画面');
}

function syncScroll(root) {
  const panes = [...root.querySelectorAll('[data-sync]')];
  let lock = false;
  panes.forEach((p) => p.addEventListener('scroll', () => { if (lock) return; lock = true; panes.forEach((q) => { if (q !== p) q.scrollTop = p.scrollTop; }); requestAnimationFrame(() => (lock = false)); }));
}

// 左右に並べて、画面全体を比べる
function pairView(r, v, size) {
  const d = v[size], id = r.id;
  const pane = (label, isNew, which) => h('div', { class: 'pane' }, h('div', { class: 'lab' }, h('span', { class: isNew ? 'badge new' : 'badge', text: isNew ? '改善後' : '現状' }), label),
    h('div', { class: 'shot', 'data-sync': '1' }, framed(id, d, which)));
  const el = h('div', { class: `pair ${size}` }, pane('現状', false, 'before'), pane(`案${v.id}`, true, 'after'));
  syncScroll(el);
  return el;
}

// AI による評価(ルールの評価とは別の枠。AI の返答であることと、誤りうることを明示する)
function aiSection(a, openPreview = () => null) {
  if (!a) return [];
  const out = [h('h2', {}, 'AI による評価', h('span', { class: 'tag', text: a.label }))];
  if (a.status !== 'ok') { out.push(h('div', { class: 'card' }, h('p', { class: 'fnote', text: `AI の評価は取得できませんでした: ${a.message}` }), h('p', { class: 'ex', text: '上の「UI/UX の評価」(ルールによる評価)は、AI を使わずに出しています。' }))); return out; }
  out.push(h('div', { class: 'card' },
    a.summary ? h('p', { class: 'aisum', text: a.summary }) : null,
    a.findings.length ? a.findings.map((f, i) => h('div', { class: 'finding' },
      h('span', { class: `sev ${f.severity}`, text: SEV[f.severity] }),
      h('div', {}, h('h3', {}, f.title, h('span', { class: 'area', text: f.area })), h('p', { class: 'why', text: f.why }),
        f.evidence ? h('div', { class: 'ev', text: `根拠: ${f.evidence}` }) : null, f.suggestion ? h('div', { class: 'ex', text: `改善の方向: ${f.suggestion}` }) : null,
        openPreview(i)))) : h('p', { text: 'AI は、追加の指摘を見つけませんでした。' }),
    a.good.length ? h('ul', { class: 'good' }, a.good.map((g) => h('li', { text: g }))) : null,
    h('p', { class: 'fnote', text: 'AI の返答です。画面の構造と文言だけを根拠にしていて、誤りを含むことがあります。測定による評価とは別に扱ってください。' })));
  return out;
}

let previewEvents;
function render(r) {
  previewEvents?.abort();
  const root = $('result'); root.classList.remove('hidden');
  const review = r.ai?.status === 'ok' ? 'AIレビュー済み' : r.ai ? 'AIレビュー未完了（ルール測定のみ）' : 'ルール測定のみ';
  const out = [h('h2', { text: r.title || r.url }), h('p', { class: 'ex', text: review })];
  const variants = r.variants.filter((v) => v.desktop || v.mobile);
  const reviewTabs = new Map();
  if (!variants.length) {
    const message = r.variants.length ? '改善後の画像を作れませんでした' : '自動で試せる改善はありません';
    out.push(h('div', { class: 'card' }, h('p', { text: message }), framed(r.id, { before: r.before.desktop }, 'before')));
  } else {
    const card = h('section', { class: 'preview-result', 'aria-label': '改善プレビュー' });
    const state = { vid: variants[0].id, size: 'desktop', mode: 'canvas', selections: new Map() };
    const body = h('div', {});
    const draw = (refocus) => {
      previewEvents?.abort();
      previewEvents = new AbortController();
      const v = variants.find((x) => x.id === state.vid);
      const size = v[state.size] ? state.size : v.desktop ? 'desktop' : 'mobile';
      const d = v[size];
      const key = `${v.id}-${size}`;
      if (!state.selections.has(key)) state.selections.set(key, { all: false, ids: new Set() });
      const controls = h('div', { class: 'tools', role: 'group', 'aria-label': '表示方法' },
        [['desktop', 'PC'], ['mobile', 'スマホ']].filter(([k]) => v[k]).map(([k, label]) => h('button', {
          type: 'button', 'data-control': k, 'aria-pressed': String(size === k), text: label,
          onclick: () => { state.size = k; draw(k); },
        })),
        [['canvas', '改善を試す'], ['pair', '左右で比較']].map(([k, label]) => h('button', {
          type: 'button', 'data-control': k, 'aria-pressed': String(state.mode === k), text: label,
          onclick: () => { state.mode = k; draw(k); },
        })));
      const view = state.mode === 'pair' ? pairView(r, v, size) : canvasView(h, r.id, d, size, state.selections.get(key), previewEvents.signal);
      const detail = h('details', { class: 'result-details' }, h('summary', { text: 'この案の変更と測定値' }),
        h('ul', { class: 'chg' }, (d.changes ?? v.changes).map((c) => h('li', { text: c }))),
        d.globalTags?.length ? h('p', { class: 'ex', text: `画面全体の変更：${d.globalTags.join('・')}` }) : null,
        d.failedOps ? h('p', { class: 'fnote', text: `${d.failedOps}件の変更は適用できませんでした` }) : null,
        v.mobileNote ? h('p', { class: 'fnote', text: v.mobileNote }) : null,
        metricRow(d.before.metrics, d.metrics, size));
      body.replaceChildren(controls, view, detail);
      if (refocus) controls.querySelector(`[data-control="${refocus}"]`)?.focus();
    };
    const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': '改善案' });
    for (const v of variants) {
      const tab = h('button', {
        type: 'button', 'aria-pressed': String(v.id === state.vid), text: v.title, onclick: (ev) => {
          state.vid = v.id;
          tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === ev.currentTarget)));
          draw();
        },
      });
      tabs.append(tab);
      if (Number.isInteger(v.reviewIndex)) reviewTabs.set(v.reviewIndex, () => {
        state.mode = 'canvas';
        tab.click();
        tab.focus();
      });
    }
    card.append(tabs, body); out.push(card); draw();
  }

  const findings = r.findings.length ? r.findings.map((f) => h('div', { class: 'finding' },
    h('span', { class: `sev ${f.severity}`, text: SEV[f.severity] }),
    h('div', {}, h('h3', {}, f.title, h('span', { class: 'area', text: f.area })), h('p', { class: 'why', text: f.why }), h('div', { class: 'ev', text: `測定: ${f.evidence}` }),
      f.examples?.length ? h('div', { class: 'ex', text: `例: ${f.examples.join(' / ')}` }) : null, f.note ? h('div', { class: 'fnote', text: f.note }) : null))) : h('p', { text: '自動で測れる範囲では、大きな問題は見つかりませんでした。' });
  out.push(h('details', { class: 'card result-details' }, h('summary', { text: `診断の詳細（指摘${r.findings.length}件）` }), findings,
    r.good.length ? h('ul', { class: 'good' }, r.good.map((g) => h('li', { text: g }))) : null));
  if (r.ai) out.push(h('details', { class: 'card result-details' }, h('summary', { text: 'AIによる評価' }),
    aiSection(r.ai, (i) => reviewTabs.has(i) ? h('button', { type: 'button', text: 'この改善を試す', onclick: reviewTabs.get(i) }) : null)));
  out.push(h('h2', { text: 'この結果について' }), h('div', { class: 'card limits' }, h('ul', {}, r.limits.map((l) => h('li', { text: l }))), r.truncated ? h('p', { text: '※ ページが非常に長いため、画像は上から 12,000px までです。' }) : null,
    r.before.mobile ? null : h('p', { text: '※ スマホ幅の画面は取得できなかったため、PC のみです。' })));
  root.replaceChildren(...out);
  root.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

// ── 起動 ──
$('provider').addEventListener('change', () => { $('apikey').value = ''; });
api('/api/providers').then((p) => {
  const select = $('provider');
  const providers = Object.entries(p);
  for (const [k, label] of providers) select.append(h('option', { value: k, text: label }));
  select.options[0].textContent = providers.length ? 'AI提供元を選択' : '使えるAI提供元がありません';
  if (Object.hasOwn(p, 'anthropic')) select.value = 'anthropic';
}).catch(() => { $('provider').options[0].textContent = 'AI提供元を読み込めませんでした'; });
$('form').addEventListener('submit', (e) => { e.preventDefault(); run({ url: $('url').value.trim() }); });
api('/api/samples').then((s) => { $('samples').replaceChildren(...Object.entries(s).map(([k, name]) => h('button', {
  type: 'button', text: name, onclick: () => run({ sample: k }, { review: false }),
}))); }).catch(() => {});
