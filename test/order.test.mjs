import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parse, evalExpr, isBinaryFieldCompare, conjuncts } from '../src/expr.mjs';
import { deriveConstraints, topoSort, sccs, edgesWithin, searchSafeOrder } from '../src/order.mjs';

/** 把表达式拆成 deriveConstraints 要的形状。 */
function cmpsOf(expr, invId = 'I1') {
  return conjuncts(parse(expr)).map((p) => {
    assert.equal(isBinaryFieldCompare(p), true, `不该拆这个：${expr}`);
    return {
      invId,
      left: p.l.t === 'field' ? { field: p.l.name } : { const: p.l.v },
      op: p.op,
      right: p.r.t === 'field' ? { field: p.r.name } : { const: p.r.v },
      ast: p,
    };
  });
}

const holdsFactory = (expr) => (invId, values) => evalExpr(parse(expr), values) === true;

test('deriveConstraints：只有一边的混合态违规时，得到一条边', () => {
  // a <= b，旧 (9,10) 新 (2,3)：只有「a 旧 b 新」违规 ⇒ a 必须先写
  const edges = deriveConstraints(
    cmpsOf('a <= b'),
    ['a', 'b'],
    { a: 9, b: 10 },
    { a: 2, b: 3 },
    holdsFactory('a <= b'),
  );
  assert.equal(edges.length, 1);
  assert.equal(edges[0].before, 'a');
  assert.equal(edges[0].after, 'b');
  assert.equal(edges[0].kind, 'old-new');
  assert.equal(edges[0].invId, 'I1');
});

test('deriveConstraints：两个混合态都违规时，两条边（必然成环）', () => {
  const edges = deriveConstraints(
    cmpsOf('a == b'),
    ['a', 'b'],
    { a: 1, b: 1 },
    { a: 2, b: 2 },
    holdsFactory('a == b'),
  );
  assert.equal(edges.length, 2);
  const keys = edges.map((e) => `${e.before}>${e.after}`).sort();
  assert.deepEqual(keys, ['a>b', 'b>a']);
});

test('deriveConstraints：两个混合态都合规时，没有约束', () => {
  // a <= b，旧 (2,8) 新 (10,12)：(10,8) 违规… 换一对都不违规的
  const edges = deriveConstraints(
    cmpsOf('a <= b'),
    ['a', 'b'],
    { a: 1, b: 10 },
    { a: 2, b: 20 },
    holdsFactory('a <= b'),
  );
  assert.deepEqual(edges, []);
});

test('deriveConstraints：一边是常量时不产生约束', () => {
  const edges = deriveConstraints(
    cmpsOf('a <= 5'),
    ['a'],
    { a: 1 },
    { a: 4 },
    holdsFactory('a <= 5'),
  );
  assert.deepEqual(edges, []);
});

test('deriveConstraints：有一边不变的字段不产生约束', () => {
  const edges = deriveConstraints(
    cmpsOf('a == b'),
    ['a'],
    { a: 1, b: 1 },
    { a: 2, b: 1 },
    holdsFactory('a == b'),
  );
  assert.deepEqual(edges, []);
});

test('deriveConstraints：同一条边被多条不变量要求时只留一条', () => {
  const all = [...cmpsOf('a <= b', 'I1'), ...cmpsOf('a < b', 'I2')];
  const holds = (invId, v) => (invId === 'I1' ? v.a <= v.b : v.a < v.b);
  const edges = deriveConstraints(all, ['a', 'b'], { a: 9, b: 10 }, { a: 2, b: 3 }, holds);
  assert.equal(edges.length, 1);
});

test('topoSort：无环时给出顺序，并按 prefer 打平', () => {
  const edges = [
    { before: 'a', after: 'b', invId: 'I1', kind: 'x' },
  ];
  const r = topoSort(['a', 'b', 'c'], edges, ['c', 'a', 'b']);
  assert.equal(r.ok, true);
  // c 无约束、prefer 里最靠前 → 先出；然后 a；然后 b
  assert.deepEqual(r.order, ['c', 'a', 'b']);
});

test('topoSort：有环时 ok=false，并给出已排出的部分', () => {
  const edges = [
    { before: 'a', after: 'b', invId: 'I1', kind: 'x' },
    { before: 'b', after: 'a', invId: 'I1', kind: 'x' },
  ];
  const r = topoSort(['a', 'b', 'c'], edges, ['a', 'b', 'c']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.order, ['c']);
});

test('sccs：二元环被合成一个分量，其余是单点分量', () => {
  const edges = [
    { before: 'a', after: 'b', invId: 'I1', kind: 'x' },
    { before: 'b', after: 'a', invId: 'I1', kind: 'x' },
  ];
  const c = sccs(['a', 'b', 'c'], edges, ['a', 'b', 'c']);
  assert.deepEqual(c, [['a', 'b'], ['c']]);
});

test('sccs：三元环', () => {
  const edges = [
    { before: 'a', after: 'b', invId: 'I1', kind: 'x' },
    { before: 'b', after: 'c', invId: 'I1', kind: 'x' },
    { before: 'c', after: 'a', invId: 'I1', kind: 'x' },
  ];
  const c = sccs(['a', 'b', 'c'], edges, ['a', 'b', 'c']);
  assert.deepEqual(c, [['a', 'b', 'c']]);
});

test('sccs：无环时全是单点', () => {
  const edges = [{ before: 'a', after: 'b', invId: 'I1', kind: 'x' }];
  const c = sccs(['a', 'b', 'c'], edges, ['a', 'b', 'c']);
  assert.deepEqual(c, [['a'], ['b'], ['c']]);
});

test('edgesWithin：只留分量内部的边', () => {
  const edges = [
    { before: 'a', after: 'b', invId: 'I1', kind: 'x' },
    { before: 'b', after: 'c', invId: 'I2', kind: 'y' },
  ];
  assert.deepEqual(edgesWithin(['a', 'b'], edges).map((e) => e.invId), ['I1']);
});

test('searchSafeOrder：能找到安全顺序', () => {
  const fields = ['a', 'b', 'c'];
  const isSafe = (order) => order.indexOf('a') < order.indexOf('b');
  const r = searchSafeOrder(fields, isSafe);
  assert.equal(r.ok, true);
  assert.ok(r.order.indexOf('a') < r.order.indexOf('b'));
  assert.ok(r.tried >= 1);
});

test('searchSafeOrder：穷举完确实没有，tried 等于 n!', () => {
  const fields = ['a', 'b'];
  const r = searchSafeOrder(fields, () => false);
  assert.equal(r.ok, false);
  assert.equal(r.tried, 2);
});

test('searchSafeOrder：字段超限时弃权，不假装搜过', () => {
  const fields = Array.from({ length: 8 }, (_, i) => `f${i}`);
  const r = searchSafeOrder(fields, () => true);
  assert.equal(r.ok, false);
  assert.equal(r.tooMany, true);
  assert.equal(r.tried, 0);
});

test('searchSafeOrder：空字段集视为安全', () => {
  const r = searchSafeOrder([], () => false);
  assert.equal(r.ok, true);
  assert.deepEqual(r.order, []);
});
