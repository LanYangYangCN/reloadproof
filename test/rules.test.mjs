import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RULES, SEVERITIES, VERDICTS, EXIT, EXIT_CODES, ruleOf, ruleCodes } from '../src/rules.mjs';

// 期望值写成独立字面量，不从被测模块推导。
// 用 EXIT[name] 当期望会让「键写错了」这件事两边一起变 undefined，断言照样绿。
const EXPECTED_EXIT = { PROVEN: 0, VIOLATED: 1, USAGE: 2, INCONCLUSIVE: 3 };
const EXPECTED_CODES = [
  'RL010', 'RL011', 'RL012', 'RL013', 'RL014',
  'RL020', 'RL021', 'RL023', 'RL024', 'RL025',
  'RL030', 'RL031',
  'RL040', 'RL041', 'RL042', 'RL044',
  'RL050', 'RL060',
];

test('规则表：编号集合与预期一致', () => {
  assert.deepEqual(ruleCodes().sort(), [...EXPECTED_CODES].sort());
  assert.equal(RULES.length, EXPECTED_CODES.length);
});

test('规则表：编号唯一且形如 RLnnn', () => {
  const seen = new Set();
  for (const r of RULES) {
    assert.match(r.code, /^RL\d{3}$/, `编号不合规：${r.code}`);
    assert.equal(seen.has(r.code), false, `编号重复：${r.code}`);
    seen.add(r.code);
  }
});

test('规则表：每条规则都有 title / why / fix，且不为空', () => {
  for (const r of RULES) {
    for (const k of ['title', 'why', 'fix']) {
      assert.equal(typeof r[k], 'string', `${r.code}.${k} 不是字符串`);
      assert.ok(r[k].trim().length >= 6, `${r.code}.${k} 太短`);
    }
  }
});

test('规则表：severity 只用五档，且五档都用到', () => {
  const used = new Set();
  for (const r of RULES) {
    assert.ok(SEVERITIES.includes(r.severity), `${r.code} 的 severity 非法：${r.severity}`);
    used.add(r.severity);
  }
  assert.deepEqual([...used].sort(), [...SEVERITIES].sort());
});

test('规则表：causeOrder 严格递增且唯一', () => {
  const orders = RULES.map((r) => r.causeOrder);
  const sorted = [...orders].sort((a, b) => a - b);
  assert.deepEqual(orders, sorted, 'RULES 数组本身就应该按 causeOrder 排好');
  assert.equal(new Set(orders).size, orders.length, 'causeOrder 有重复');
});

test('规则表：退出码四值铺满 0..3', () => {
  const values = Object.values(EXIT_CODES).sort((a, b) => a - b);
  assert.deepEqual(values, [0, 1, 2, 3]);
});

test('规则表：EXIT_CODES 的键是结论值，不是常量名', () => {
  // 这条曾经出过事：键写成 VERDICTS.PROVEN 的「常量名」会让 EXIT_CODES['proven'] 取不到。
  for (const [name, code] of Object.entries(EXPECTED_EXIT)) {
    assert.equal(EXIT_CODES[VERDICTS[name]], code, `EXIT_CODES[${VERDICTS[name]}] 应该是 ${code}`);
    assert.equal(EXIT[name], code, `EXIT.${name} 应该是 ${code}`);
  }
  assert.equal(EXIT_CODES.PROVEN, undefined, 'EXIT_CODES 里不该有常量名做键');
});

test('规则表：ruleOf 命中与未命中', () => {
  assert.equal(ruleOf('RL040').severity, 'critical');
  assert.equal(ruleOf('RL999'), null);
  assert.equal(ruleOf(''), null);
});
