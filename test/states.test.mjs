import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeConfig } from '../src/config.mjs';
import {
  changingFields,
  varyingFields,
  stateFor,
  formatState,
  maskKey,
  prefixMasks,
  intervalMasks,
  allMasks,
  reachableMasks,
  projectMasks,
} from '../src/states.mjs';

function cfg(over = {}) {
  return normalizeConfig({
    fields: { a: {}, b: {}, c: {}, boot: { bootOnly: true } },
    invariants: [{ id: 'I1', expr: 'a <= b' }],
    reload: { mode: 'sequential', steps: ['b', 'a'] },
    readers: [{ name: 'r', mode: 'snapshot' }],
    from: { a: 1, b: 2, c: 3, boot: 9 },
    to: { a: 5, b: 6, c: 3, boot: 9 },
    ...over,
  });
}

test('changingFields：只列取值真的变了的字段，保持声明顺序', () => {
  assert.deepEqual(changingFields(cfg()), ['a', 'b']);
});

test('varyingFields：sequential 下是 steps ∩ changing', () => {
  assert.deepEqual(varyingFields(cfg()), ['b', 'a']);
});

test('varyingFields：atomic 下是所有会变的字段', () => {
  const c = cfg({ reload: { mode: 'atomic' } });
  assert.deepEqual(varyingFields(c), ['a', 'b']);
});

test('varyingFields：不在 steps 里但会变的字段不算可刷新（那正是 RL021 的 bug）', () => {
  const c = cfg({ reload: { mode: 'sequential', steps: ['a'] } });
  assert.deepEqual(varyingFields(c), ['a']);
  assert.deepEqual(changingFields(c), ['a', 'b']);
});

test('stateFor / formatState：`*` 标出已刷新的字段', () => {
  const c = cfg();
  assert.deepEqual(stateFor(c, new Set()), { a: 1, b: 2, c: 3, boot: 9 });
  assert.deepEqual(stateFor(c, new Set(['b'])), { a: 1, b: 6, c: 3, boot: 9 });
  assert.equal(formatState(c, new Set()), '{ a=1 b=2 c=3 boot=9 }');
  assert.equal(formatState(c, new Set(['a', 'b'])), '{ a=5* b=6* c=3 boot=9 }');
});

test('maskKey：稳定编码，按声明顺序', () => {
  const c = cfg();
  assert.equal(maskKey(c, new Set()), '');
  assert.equal(maskKey(c, new Set(['b', 'a'])), 'a|b');
});

test('prefixMasks：n+1 个，且第 k 个恰好前 k 个为新值', () => {
  const m = prefixMasks(['x', 'y', 'z']);
  assert.equal(m.length, 4);
  assert.deepEqual([...m[0]], []);
  assert.deepEqual([...m[1]], ['x']);
  assert.deepEqual([...m[2]], ['x', 'y']);
  assert.deepEqual([...m[3]], ['x', 'y', 'z']);
});

test('intervalMasks：全部连续区间，(n+1)(n+2)/2 个', () => {
  const m = intervalMasks(['x', 'y', 'z']);
  assert.equal(m.length, 10);
  const keys = m.map((s) => [...s].join('|'));
  // 10 个区间落到 7 个不同的集合上（空集出现 4 次），这是对的
  assert.deepEqual([...new Set(keys)].sort(), ['', 'x', 'x|y', 'x|y|z', 'y', 'y|z', 'z']);
  assert.equal(keys.filter((k) => k === '').length, 4);
});

test('allMasks：2^n 个，顺序按位递增', () => {
  const m = allMasks(['p', 'q']);
  assert.equal(m.length, 4);
  assert.deepEqual(m.map((s) => [...s].join('|')), ['', 'p', 'q', 'p|q']);
});

test('allMasks：字段太多直接拒绝，不悄悄抽样', () => {
  assert.throws(() => allMasks(Array.from({ length: 21 }, (_, i) => `f${i}`)), RangeError);
});

test('reachableMasks：读取顺序与写入顺序一致时，全部 2^n 都可达', () => {
  const r = reachableMasks(['a', 'b'], ['a', 'b']);
  assert.equal(r.length, 4);
  assert.deepEqual(r.map((s) => [...s].sort().join('|')).sort(), ['', 'a', 'a|b', 'b']);
});

test('reachableMasks：读顺序与写顺序相反时，最后一个写的字段不可能单独为新值', () => {
  // 写：b 先、a 后。读：a 先、b 后。
  // 想读到 a 新 / b 旧 ⇒ 读 a 必须在写 a 之后（也是最后一次写），
  // 但读 b 更晚，那时 b 必然已是新值 ⇒ 不可达。
  const r = reachableMasks(['a', 'b'], ['b', 'a']);
  const keys = r.map((s) => [...s].sort().join('|')).sort();
  assert.deepEqual(keys, ['', 'a|b', 'b']);
  assert.equal(keys.includes('a'), false);
});

test('reachableMasks：n=3 时是 2^3 的真子集', () => {
  const r = reachableMasks(['a', 'b', 'c'], ['c', 'b', 'a']);
  assert.ok(r.length < 8, `应该是真子集，实际 ${r.length} 个`);
  const keys = r.map((s) => [...s].sort().join('|'));
  assert.equal(keys.includes('a'), false, '最后写的 a 不该能单独为新值');
  assert.ok(keys.includes('a|b|c'), '全旧与全新必须可达');
  assert.ok(keys.includes(''), '全旧必须可达');
});

test('reachableMasks：前缀态对任意读顺序都可达（所以 RL040 与读顺序无关）', () => {
  const write = ['c', 'b', 'a'];
  for (const read of [['a', 'b', 'c'], ['b', 'c', 'a'], ['c', 'a', 'b']]) {
    const r = reachableMasks(read, write);
    const keys = new Set(r.map((s) => [...s].sort().join('|')));
    for (let k = 0; k <= write.length; k += 1) {
      const prefix = write.slice(0, k).sort().join('|');
      assert.ok(keys.has(prefix), `读顺序 ${read.join('')} 下前缀 ${k} 应该可达`);
    }
  }
});

test('reachableMasks：读顺序里出现写入顺序没有的字段 → 抛错', () => {
  assert.throws(() => reachableMasks(['a', 'z'], ['a', 'b']), /不在 writeOrder 里/);
});

test('projectMasks：投影后去重，保持首次出现顺序', () => {
  const masks = [new Set(['a', 'x']), new Set(['a']), new Set(['x']), new Set()];
  const out = projectMasks(masks, ['a']);
  assert.deepEqual(out.map((s) => [...s].join('|')), ['a', '']);
});
