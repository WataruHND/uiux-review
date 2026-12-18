import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { perceive } from '../perceive.mjs';
import { reviewProposals, buildReviewProposal } from '../review-proposals.mjs';
import * as guards from '../review-proposals.mjs';

const url = 'about:blank';
const action = 'emphasize-button';
const review = (targetRef) => ({ status: 'ok', findings: [{ title: '予約', preview: { targetRef, action } }] });
const browser = await chromium.launch();
after(() => browser.close());

async function withPage(fn) {
  const page = await browser.newPage();
  try { await fn(page); } finally { await page.close(); }
}

async function find(page) {
  const { elements } = await perceive(page);
  const [ref] = Object.entries(elements).find(([, e]) => e.role === 'link' && e.text === '予約する');
  return { ref, elements };
}

async function candidate(page, markup) {
  await page.setContent(markup);
  const { ref, elements } = await find(page);
  const [idea] = reviewProposals(review(ref), { url, elements });
  assert.ok(idea);
  return idea;
}

test('読み直した画面で別の親にある同名同リンクを対象にしない', () => withPage(async (page) => {
  const idea = await candidate(page, '<main><a href="#booking">予約する</a></main>');
  await page.setContent('<footer><a href="#booking">予約する</a></footer>');
  const { elements } = await find(page);
  assert.equal(buildReviewProposal(idea, { url, elements }), null);
}));

test('親のタグが同じでも別セクションの見出しが違えば除外する', () => withPage(async (page) => {
  const idea = await candidate(page, '<main><section><h2>オンライン診療</h2><a href="#booking">予約する</a></section></main>');
  await page.setContent('<main><section><h2>現地診療</h2><a href="#booking">予約する</a></section></main>');
  const { elements } = await find(page);
  assert.equal(buildReviewProposal(idea, { url, elements }), null);
}));

test('強調しても子要素の文字色と背景色は変わらない', () => withPage(async (page) => {
  const idea = await candidate(page, '<main><a href="#booking" style="background:white"><span style="color:black">予約する</span></a></main>');
  const { elements } = await find(page);
  const [op] = buildReviewProposal(idea, { url, elements }).ops;
  const state = await page.locator('a').evaluate((el, css) => {
    for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value, 'important');
    return [getComputedStyle(el).backgroundColor, getComputedStyle(el.firstElementChild).color];
  }, op.css);
  assert.deepEqual(state, ['rgb(255, 255, 255)', 'rgb(0, 0, 0)']);
}));

test('適用直前に同じノードの文言が変わったらスタイルを適用しない', () => withPage(async (page) => {
  const idea = await candidate(page, '<main><a href="#booking">予約する</a></main>');
  const { ref, elements } = await find(page);
  const [op] = buildReviewProposal(idea, { url, elements }).ops;
  const target = page.locator(`aria-ref=${ref}`);
  await target.evaluate((el) => { el.textContent = '予約の取消'; });
  assert.equal(await guards.inspectReviewTarget(target, idea.reviewTarget, ref, op.css), null);
  assert.equal(await target.evaluate((el) => el.getAttribute('style')), null);
}));

test('撮影後の確認で同じノードのリンク先の変化を検出する', () => withPage(async (page) => {
  const idea = await candidate(page, '<main><a href="#booking">予約する</a></main>');
  const { ref, elements } = await find(page);
  const [op] = buildReviewProposal(idea, { url, elements }).ops;
  const target = page.locator(`aria-ref=${ref}`);
  const before = await guards.inspectReviewTarget(target, idea.reviewTarget, ref);
  const applied = await guards.inspectReviewTarget(target, idea.reviewTarget, ref, op.css);
  assert.ok(before && applied);
  assert.notDeepEqual(before.style, (await guards.inspectReviewTarget(target, idea.reviewTarget, ref, null, op.css)).style);
  await target.evaluate((el) => el.setAttribute('href', '#cancel'));
  assert.equal(await guards.inspectReviewTarget(target, idea.reviewTarget, ref, null, op.css), null);
}));

test('CSS指定値が計算後の値を変えないなら変化なしと判定できる', () => withPage(async (page) => {
  const markup = '<main><a href="#booking" style="outline:3px solid #1e40af;outline-offset:2px">予約する</a></main>';
  const idea = await candidate(page, markup);
  const { ref, elements } = await find(page);
  const [op] = buildReviewProposal(idea, { url, elements }).ops;
  const target = page.locator(`aria-ref=${ref}`);
  const before = await guards.inspectReviewTarget(target, idea.reviewTarget, ref, null, op.css);
  const after = await guards.inspectReviewTarget(target, idea.reviewTarget, ref, op.css);
  assert.deepEqual(before.style, after.style);
}));
