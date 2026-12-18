import test from 'node:test';
import assert from 'node:assert/strict';
import { readReviewPreview, reviewProposals, buildReviewProposal } from '../review-proposals.mjs';

const url = 'https://example.invalid/';
const button = { context: 'main', tag: 'button', role: 'button', text: '予約する', name: '予約する', visible: true, x: 10, y: 20, w: 80, h: 30 };
const paragraph = { context: 'main', tag: 'p', role: 'paragraph', text: '診療時間', visible: true, x: 10, y: 50, w: 80, h: 30, paddingBlockStart: 4 };
const field = (targetRef, action) => ({ targetRef, action });
const review = (preview) => ({ status: 'ok', findings: [{ title: '見つけにくい', preview }] });

test('許可した変更と要素番号だけを受け付ける', () => {
  assert.deepEqual(readReviewPreview(field('e1', 'emphasize-button')), field('e1', 'emphasize-button'));
  assert.equal(readReviewPreview(field('e1', 'insert')), null);
  assert.equal(readReviewPreview({ ...field('e1', 'emphasize-button'), css: {} }), null);
  assert.equal(readReviewPreview(field('#booking', 'emphasize-button')), null);
});

test('再撮影時の新しい番号を使い、対象が複数なら適用しない', () => {
  const [proposal] = reviewProposals(review(field('e1', 'emphasize-button')), { url, elements: { e1: button } });
  assert.equal(buildReviewProposal(proposal, { url, elements: { e4: button } }).ops[0].ref, 'e4');
  assert.equal(buildReviewProposal(proposal, { url, elements: { e4: button, e5: button } }), null);
  assert.equal(buildReviewProposal(proposal, { url: `${url}other`, elements: { e4: button } }), null);
});

test('余白は計測値から作り、対象外の要素や撮影範囲外には適用しない', () => {
  const result = review(field('e1', 'add-spacing'));
  assert.deepEqual(reviewProposals(result, { url, elements: { e1: button } }), []);
  assert.deepEqual(reviewProposals(result, { url, elements: { e1: { ...paragraph, y: 12000 } } }), []);
  const [proposal] = reviewProposals(result, { url, elements: { e1: paragraph } });
  const [op] = buildReviewProposal(proposal, { url, elements: { e1: paragraph } }).ops;
  assert.deepEqual(op, { op: 'style', ref: 'e1', css: { 'padding-block-start': '12px' } });
});

test('AIレビューが失敗した場合はAI案を作らない', () => {
  assert.deepEqual(reviewProposals({ status: 'error' }, { url, elements: {} }), []);
});
