import test from 'node:test';
import assert from 'node:assert/strict';
import { markerBox } from '../components.mjs';
import { previewLayout } from '../public/canvas.js';

const a = { id: 'a', before: { y: 0, h: 40 }, after: { y: 0, h: 60 },
  markerBefore: { x: 0, y: 0, w: 10, h: 40 }, markerAfter: { x: 0, y: 0, w: 10, h: 60 } };
const b = { id: 'b', before: { y: 50, h: 50 }, after: { y: 70, h: 50 },
  markerBefore: { x: 70, y: 50, w: 30, h: 50 }, markerAfter: { x: 70, y: 70, w: 30, h: 50 } };
const data = { w: 100, h: 120, before: { w: 100, h: 100 }, compose: true, components: [a, b], gaps: [{ y: 40, h: 10 }] };

test('伸びた部品の次にある目印も、現状・部分適用・全体適用に追従する', () => {
  const before = previewLayout(data, { all: false, ids: new Set() });
  const partial = previewLayout(data, { all: false, ids: new Set(['a']) });
  const all = previewLayout(data, { all: true, ids: new Set() });
  assert.equal(before.marks[1].top, 50);
  assert.equal(partial.marks[1].top, 70 / 120 * 100);
  assert.deepEqual(partial.marks.map((m) => [m.side, m.applied]), [['left', true], ['right', false]]);
  assert.equal(all.marks[1].top, partial.marks[1].top);
  assert.equal(all.parts.length, 1);
  assert.equal(previewLayout(data, { all: false, ids: new Set(['a', 'b']) }).parts.length, 3);
});

test('切り替えられない帯や目印のない案でも、全体プレビューは使える', () => {
  const isolated = previewLayout({ ...data, compose: false }, { all: false, ids: new Set(['a']) });
  assert.equal(isolated.parts.length, 1);
  assert.equal(isolated.marks[0].applied, false);
  const global = previewLayout({ ...data, compose: false, components: [] }, { all: true, ids: new Set() });
  assert.equal(global.parts[0].h, 120);
  assert.equal(global.marks.length, 0);
});

test('目印は撮影範囲に収め、範囲外の部品は出さない', () => {
  const boxes = { a: { x: -5, y: 95, w: 30, h: 20 }, b: { x: 20, y: 105, w: 25, h: 30 } };
  assert.deepEqual(markerBox({ ids: ['a', 'b'] }, boxes, { w: 100, h: 100 }), { x: 0, y: 95, w: 25, h: 5 });
  assert.equal(markerBox({ ids: ['b'] }, boxes, { w: 100, h: 100 }), null);
});
