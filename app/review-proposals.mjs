// AIの回答は対象の参照番号と変更の種類だけを使う。CSSはアプリ側の定義から作る。
import { readElement } from './perceive.mjs';

const ACTIONS = new Map([
  ['emphasize-button', 'ボタンを目立たせる'],
  ['add-spacing', '文章の上に余白を足す'],
]);
const REF = /^e[1-9]\d{0,5}$/;
const MAX_Y = 12000;
const normalize = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

export function readReviewPreview(preview) {
  if (!preview || Array.isArray(preview) || typeof preview !== 'object' || Object.keys(preview).length !== 2) return null;
  const { targetRef, action } = preview;
  if (!Object.hasOwn(preview, 'targetRef') || !Object.hasOwn(preview, 'action')) return null;
  return typeof targetRef === 'string' && REF.test(targetRef) && ACTIONS.has(action) ? { targetRef, action } : null;
}

function targetFor(element, action) {
  if (!element || !element.visible || element.w < 1 || element.h < 1 || element.y < 0 || element.y + element.h > MAX_Y) return null;
  const { tag, role } = element;
  const href = typeof element.href === 'string' ? element.href : null;
  const text = normalize(element.text);
  if (!text || text.length >= 60 || !element.context) return null;
  if (action === 'emphasize-button' && !((tag === 'button' && role === 'button') || (tag === 'a' && href && ['link', 'button'].includes(role)))) return null;
  if (action === 'add-spacing' && !(tag === 'p' || /^h[1-6]$/.test(tag))) return null;
  return { tag, role, href, text, name: normalize(element.name), context: element.context };
}

function resolveTarget(elements, action, target) {
  const matches = Object.entries(elements).filter(([ref, element]) => {
    if (!REF.test(ref)) return false;
    const candidate = targetFor(element, action);
    return candidate && Object.entries(target).every(([key, value]) => candidate[key] === value);
  });
  return matches.length === 1 ? matches[0] : null;
}

export function reviewProposals(review, { url, elements }) {
  if (review?.status !== 'ok') return [];
  const items = [];
  const seen = new Set();
  for (const [index, finding] of review.findings.entries()) {
    const preview = readReviewPreview(finding.preview);
    if (!preview || seen.has(preview.targetRef)) continue;
    const target = targetFor(elements[preview.targetRef], preview.action);
    if (!target || resolveTarget(elements, preview.action, target)?.[0] !== preview.targetRef) continue;
    const title = ACTIONS.get(preview.action);
    items.push({ id: `ai-${index + 1}`, title: `AI案${items.length + 1}：${title}`, tag: 'AI', summary: finding.title,
      changes: [`${target.text}：${title}`], fixes: [], ops: [], source: 'ai', reviewIndex: index,
      reviewTarget: { url, target, action: preview.action } });
    seen.add(preview.targetRef);
    if (items.length === 2) break;
  }
  return items;
}

export function buildReviewProposal(proposal, { url, elements }) {
  const { reviewTarget: { url: reviewedUrl, target, action } } = proposal;
  if (url !== reviewedUrl) return null;
  const match = resolveTarget(elements, action, target);
  if (!match) return null;
  const [ref, element] = match;
  let css;
  if (action === 'emphasize-button') {
    css = { outline: '3px solid #1e40af', 'outline-offset': '2px' };
  } else {
    const padding = element.paddingBlockStart;
    if (!Number.isFinite(padding) || padding < 0 || padding > 48) return null;
    css = { 'padding-block-start': `${padding + 8}px` };
  }
  return { ...proposal, ops: [{ op: 'style', ref, css }] };
}

export async function inspectReviewTarget(locator, expected, ref, css = null, trackedCss = css, baseline = null) {
  // 短縮プロパティではなく計算済みの各値で比較する。
  const properties = Object.keys(trackedCss ?? {}).flatMap((key) => key === 'outline'
    ? ['outline-color', 'outline-style', 'outline-width'] : [key]);
  return locator.evaluate(readElement, { ref, expected, css, properties, baseline }, { timeout: 1500 }).catch(() => null);
}

export function sameReviewStyle(a, b) {
  return a.style.length === b.style.length && a.style.every((value, i) => value === b.style[i]);
}
