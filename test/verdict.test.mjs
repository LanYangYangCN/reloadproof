import { test } from 'node:test';
import assert from 'node:assert/strict';

import { verdictOf, countsOf, exitOf, isFailing } from '../src/verdict.mjs';
import { VERDICTS, EXIT_CODES, EXIT } from '../src/rules.mjs';

/** 只造 verdict 层关心的那一个字段，不碰完整 finding。 */
const f = (...severities) => severities.map((severity) => ({ severity }));

test('没有任何结论 → proven', () => {
  assert.equal(verdictOf([]), VERDICTS.PROVEN);
  assert.equal(verdictOf([]), 'proven');
});

test('只有 info → 仍然是 proven（info 是提示，不是问题）', () => {
  assert.equal(verdictOf(f('info', 'info')), 'proven');
});

test('warn / error / critical 三档都算 violated', () => {
  for (const s of ['warn', 'error', 'critical']) {
    assert.equal(verdictOf(f(s)), 'violated', `${s} 应该让结论变成 violated`);
  }
});

test('undecidable 单独出现 → inconclusive', () => {
  assert.equal(verdictOf(f('undecidable')), 'inconclusive');
});

test('critical 与 undecidable 同时出现 → inconclusive（证据层优先）', () => {
  // 这条是退出码设计的地基：算不出来的东西不能报成「有问题」（1），
  // 否则开发者会去修一个可能根本不存在的违规。
  assert.equal(verdictOf(f('critical', 'undecidable')), 'inconclusive');
  assert.equal(exitOf(verdictOf(f('critical', 'undecidable'))), 3);
});

test('info 与 undecidable 同时出现 → inconclusive', () => {
  assert.equal(verdictOf(f('info', 'undecidable')), 'inconclusive');
});

test('countsOf 五档都数，且返回的是新对象', () => {
  const c = countsOf(f('critical', 'error', 'warn', 'info', 'undecidable', 'info'));
  assert.deepEqual(c, { critical: 1, error: 1, warn: 1, info: 2, undecidable: 1 });
  const empty = countsOf([]);
  assert.deepEqual(empty, { critical: 0, error: 0, warn: 0, info: 0, undecidable: 0 });
  assert.notEqual(countsOf([]), empty, '每次都该是新对象，别把共享状态漏出去');
});

test('countsOf 遇到未知严重度 → RangeError，不静默计数', () => {
  assert.throws(() => countsOf([{ severity: 'fatal' }]), RangeError);
  assert.throws(() => countsOf([{ severity: undefined }]), RangeError);
});

test('exitOf 四态铺满 0 / 1 / 3 / 2', () => {
  assert.equal(exitOf('proven'), 0);
  assert.equal(exitOf('violated'), 1);
  assert.equal(exitOf('inconclusive'), 3);
  assert.equal(exitOf('usage'), 2);
  // 与 EXIT 常量必须是同一个数 —— 两处写死会漂移。
  assert.equal(exitOf('proven'), EXIT.PROVEN);
  assert.equal(exitOf('violated'), EXIT.VIOLATED);
  assert.equal(exitOf('usage'), EXIT.USAGE);
  assert.equal(exitOf('inconclusive'), EXIT.INCONCLUSIVE);
});

test('exitOf 遇到未知结论 → RangeError', () => {
  assert.throws(() => exitOf('ok'), RangeError);
  assert.throws(() => exitOf(''), RangeError);
});

test('VERDICTS 的四个值都能算出退出码，反向也一一对上', () => {
  const verdicts = Object.values(VERDICTS);
  assert.equal(verdicts.length, 4);
  const codes = verdicts.map(exitOf).sort();
  assert.deepEqual(codes, [0, 1, 2, 3], '四个结论必须映射到四个互不相同的退出码');
  assert.deepEqual(
    Object.keys(EXIT_CODES).sort(),
    [...verdicts].sort(),
    'EXIT_CODES 的键集合必须与 VERDICTS 的值集合完全相同',
  );
});

test('isFailing：critical / error / warn 是，info / undecidable 不是', () => {
  assert.equal(isFailing('critical'), true);
  assert.equal(isFailing('error'), true);
  assert.equal(isFailing('warn'), true);
  assert.equal(isFailing('info'), false);
  assert.equal(isFailing('undecidable'), false);
  assert.equal(isFailing('nope'), false);
});
