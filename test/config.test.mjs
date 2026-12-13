import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeConfig, ConfigError, targetOf, originOf } from '../src/config.mjs';

const base = () => ({
  name: 'demo',
  fields: { a: {}, b: {}, c: {} },
  invariants: [{ id: 'I1', expr: 'a <= b' }],
  reload: { mode: 'sequential', steps: ['b', 'a', 'c'] },
  readers: [{ name: 'r', mode: 'snapshot' }],
  from: { a: 1, b: 2, c: 3 },
  to: { a: 2, b: 3, c: 4 },
});

test('归一化：默认值', () => {
  const c = normalizeConfig(base());
  assert.equal(c.reload.onFailure, 'abort');
  assert.equal(c.reload.rollbackOrder, 'reverse');
  assert.deepEqual(c.fields.map((f) => f.bootOnly), [false, false, false]);
  assert.equal(c.name, 'demo');
});

test('归一化：name 缺省', () => {
  const raw = base();
  delete raw.name;
  assert.equal(normalizeConfig(raw).name, '(未命名)');
});

test('归一化：字段顺序按声明顺序，不排序', () => {
  const c = normalizeConfig(base());
  assert.deepEqual(c.fieldNames, ['a', 'b', 'c']);
});

test('归一化：targetOf / originOf', () => {
  const c = normalizeConfig(base());
  assert.equal(targetOf(c, 'a'), 2);
  assert.equal(originOf(c, 'a'), 1);
});

test('归一化：不认识的顶层字段报错（不静默忽略）', () => {
  const raw = base();
  raw.invariant = raw.invariants;
  assert.throws(() => normalizeConfig(raw), /不认识的字段 "invariant"/);
});

test('归一化：字段级 / reload / reader 的白名单', () => {
  const r1 = base();
  r1.fields.a = { bootonly: true };
  assert.throws(() => normalizeConfig(r1), /不认识的字段 "bootonly"/);

  const r2 = base();
  r2.reload.onFail = 'abort';
  assert.throws(() => normalizeConfig(r2), /不认识的字段 "onFail"/);

  const r3 = base();
  r3.readers = [{ name: 'r', mode: 'snapshot', read: ['a'] }];
  assert.throws(() => normalizeConfig(r3), /不认识的字段 "read"/);
});

test('归一化：字段名必须是合法标识符（表达式里要用它）', () => {
  const raw = base();
  raw.fields = { 'a-b': {}, b: {} };
  raw.from = { 'a-b': 1, b: 2 };
  raw.to = { 'a-b': 2, b: 3 };
  raw.reload.steps = ['b', 'a-b'];
  assert.throws(() => normalizeConfig(raw), /不是合法标识符/);
});

test('归一化：from / to 必须覆盖全部字段且不多不少', () => {
  const r1 = base();
  delete r1.from.c;
  assert.throws(() => normalizeConfig(r1), /缺少字段 "c" 的取值/);

  const r2 = base();
  r2.to.d = 9;
  assert.throws(() => normalizeConfig(r2), /字段 "d" 没有在 fields 里声明/);
});

test('归一化：取值必须是有限数值', () => {
  const r1 = base();
  r1.from.a = '1';
  assert.throws(() => normalizeConfig(r1), /必须是有限数值/);

  const r2 = base();
  r2.to.a = Number.NaN;
  assert.throws(() => normalizeConfig(r2), /必须是有限数值/);
});

test('归一化：fields 不能为空，invariants 不能为空', () => {
  const r1 = base();
  r1.fields = {};
  assert.throws(() => normalizeConfig(r1), /至少声明一个字段/);

  const r2 = base();
  r2.invariants = [];
  assert.throws(() => normalizeConfig(r2), /至少要声明一条不变量/);
});

test('归一化：不变量 id 唯一且字符受限', () => {
  const r1 = base();
  r1.invariants = [{ id: 'I1', expr: 'a <= b' }, { id: 'I1', expr: 'a <= c' }];
  assert.throws(() => normalizeConfig(r1), /不变量 id 重复/);

  const r2 = base();
  r2.invariants = [{ id: 'I 1', expr: 'a <= b' }];
  assert.throws(() => normalizeConfig(r2), /id 只能含字母数字下划线连字符/);
});

test('归一化：sequential 必须有 steps，且 steps 里的字段必须已声明、不重复', () => {
  const r1 = base();
  r1.reload = { mode: 'sequential' };
  assert.throws(() => normalizeConfig(r1), /sequential 模式必须给出 steps/);

  const r2 = base();
  r2.reload.steps = ['a', 'zzz'];
  assert.throws(() => normalizeConfig(r2), /字段 "zzz" 没有在 fields 里声明/);

  const r3 = base();
  r3.reload.steps = ['a', 'a', 'b'];
  assert.throws(() => normalizeConfig(r3), /写入步骤重复/);
});

test('归一化：atomic 允许带 steps（那是声明与实现矛盾，交给 RL020 报）', () => {
  const raw = base();
  raw.reload = { mode: 'atomic', steps: ['b', 'a'] };
  const c = normalizeConfig(raw);
  assert.equal(c.reload.mode, 'atomic');
  assert.deepEqual(c.reload.steps, ['b', 'a']);
});

test('归一化：mode / onFailure / rollbackOrder 取值受限', () => {
  const r1 = base();
  r1.reload.mode = 'incremental';
  assert.throws(() => normalizeConfig(r1), /必须是 sequential 或 atomic/);

  const r2 = base();
  r2.reload.onFailure = 'retry';
  assert.throws(() => normalizeConfig(r2), /必须是 abort 或 rollback/);

  const r3 = base();
  r3.reload.rollbackOrder = 'random';
  assert.throws(() => normalizeConfig(r3), /必须是 reverse 或 forward/);
});

test('归一化：读者 —— readOrder 需要 reads，且必须是它的一个排列', () => {
  const r1 = base();
  r1.readers = [{ name: 'r', mode: 'per-field', readOrder: ['a', 'b'] }];
  assert.throws(() => normalizeConfig(r1), /必须同时声明 reads/);

  const r2 = base();
  r2.readers = [{ name: 'r', mode: 'per-field', reads: ['a', 'b'], readOrder: ['a'] }];
  assert.throws(() => normalizeConfig(r2), /必须是 reads 的一个排列/);

  const r3 = base();
  r3.readers = [{ name: 'r', mode: 'per-field', reads: ['a', 'b'], readOrder: ['a', 'b', 'a'] }];
  assert.throws(() => normalizeConfig(r3), /必须是 reads 的一个排列|读取字段重复/);
});

test('归一化：快照读者不该声明 reads（它一次拿整份配置）', () => {
  const raw = base();
  raw.readers = [{ name: 'r', mode: 'snapshot', reads: ['a'] }];
  assert.throws(() => normalizeConfig(raw), /不应该声明 reads/);
});

test('归一化：读者名唯一，读者数组可以为空', () => {
  const r1 = base();
  r1.readers = [{ name: 'r', mode: 'snapshot' }, { name: 'r', mode: 'snapshot' }];
  assert.throws(() => normalizeConfig(r1), /读者名重复/);

  const r2 = base();
  r2.readers = [];
  assert.equal(normalizeConfig(r2).readers.length, 0);
});

test('归一化：根不是对象、字段不是对象都要报错', () => {
  assert.throws(() => normalizeConfig([]), /配置根必须是一个对象/);
  assert.throws(() => normalizeConfig('x'), /配置根必须是一个对象/);
  const raw = base();
  raw.fields.a = 1;
  assert.throws(() => normalizeConfig(raw), /必须是对象/);
});

test('归一化：ConfigError 带路径', () => {
  const raw = base();
  raw.fields.a = { bootOnly: 'yes' };
  try {
    normalizeConfig(raw);
    assert.fail('应该抛错');
  } catch (e) {
    assert.ok(e instanceof ConfigError);
    assert.equal(e.path, 'fields.a.bootOnly');
  }
});
