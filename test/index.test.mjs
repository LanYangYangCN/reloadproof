import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as api from '../src/index.mjs';
import { RULES, ruleCodes } from '../src/rules.mjs';

/**
 * 门面导出的完整名单。多一个少一个都要在这里显式改，
 * 因为 README 与 demo 数的就是这个数。
 */
const EXPECTED = [
  // version
  'VERSION',
  'TOOL',
  // rules
  'RULES',
  'VERDICTS',
  'SEVERITIES',
  'EXIT',
  'EXIT_CODES',
  'ruleOf',
  'ruleCodes',
  // expr
  'ExprError',
  'tokenize',
  'parse',
  'evalExpr',
  'collectFields',
  'conjuncts',
  'isBinaryFieldCompare',
  'formatAst',
  // config
  'ConfigError',
  'normalizeConfig',
  'targetOf',
  'originOf',
  'IDENT',
  'RELOAD_MODES',
  'FAILURE_MODES',
  'ROLLBACK_ORDERS',
  'READER_MODES',
  // states
  'changingFields',
  'varyingFields',
  'stateFor',
  'formatState',
  'maskKey',
  'prefixMasks',
  'intervalMasks',
  'allMasks',
  'reachableMasks',
  'projectMasks',
  // order
  'deriveConstraints',
  'topoSort',
  'sccs',
  'edgesWithin',
  'searchSafeOrder',
  // analyze
  'analyzeConfig',
  'AnalyzeError',
  'ENUM_LIMIT',
  'MASK_LIMIT',
  // verdict
  'verdictOf',
  'countsOf',
  'exitOf',
  'isFailing',
  // report
  'renderCheck',
  'renderJson',
  'renderRules',
  'renderExplain',
  'renderTrace',
  'renderOrder',
  // cli
  'run',
  'main',
  'USAGE',
];

test('门面导出恰好是这 58 个，不多不少', () => {
  const actual = Object.keys(api).sort();
  assert.deepEqual(actual, [...EXPECTED].sort());
  assert.equal(EXPECTED.length, 58);
  assert.equal(new Set(EXPECTED).size, 58, '名单里不该有重复');
});

test('每个导出都不是 undefined（漏写 export 会变成 undefined，不是报错）', () => {
  for (const name of EXPECTED) {
    assert.notEqual(api[name], undefined, `${name} 导出了但是 undefined`);
  }
});

test('常量层的值能被下游直接信任', () => {
  assert.equal(api.TOOL, 'reloadproof');
  assert.match(api.VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(api.TOOL, 'reloadproof', 'TOOL 必须等于 npm 包名，否则 bin 与文档会漂移');
});

test('函数层都是函数，错误类都是 Error 的子类', () => {
  const NON_FN = [
    'VERSION', 'TOOL', 'USAGE',
    'RULES', 'VERDICTS', 'SEVERITIES', 'EXIT', 'EXIT_CODES',
    'IDENT', 'RELOAD_MODES', 'FAILURE_MODES', 'ROLLBACK_ORDERS', 'READER_MODES',
    'ENUM_LIMIT', 'MASK_LIMIT',
    'ExprError', 'ConfigError', 'AnalyzeError',
  ];
  const fns = EXPECTED.filter((n) => !NON_FN.includes(n));
  assert.ok(fns.length > 0);
  for (const name of fns) {
    assert.equal(typeof api[name], 'function', `${name} 应该是函数`);
  }
  for (const name of ['ExprError', 'ConfigError', 'AnalyzeError']) {
    assert.equal(typeof api[name], 'function');
    assert.ok(new api[name]('x') instanceof Error, `${name} 应该是 Error 的子类`);
  }
});

test('枚举常量都是非空的字符串数组，且没有重复', () => {
  for (const name of ['SEVERITIES', 'RELOAD_MODES', 'FAILURE_MODES', 'ROLLBACK_ORDERS', 'READER_MODES']) {
    const v = api[name];
    assert.ok(Array.isArray(v) && v.length > 0, `${name} 应该是非空数组`);
    for (const x of v) assert.equal(typeof x, 'string');
    assert.equal(new Set(v).size, v.length, `${name} 里有重复项`);
  }
});

test('ENUM_LIMIT 与 MASK_LIMIT 是正数，且 MASK_LIMIT 更大', () => {
  assert.ok(Number.isInteger(api.ENUM_LIMIT) && api.ENUM_LIMIT > 0);
  assert.ok(Number.isInteger(api.MASK_LIMIT) && api.MASK_LIMIT > 0);
  assert.ok(api.MASK_LIMIT > api.ENUM_LIMIT, '2^n 的规模上限本来就该比 n! 宽');
});

test('ruleCodes 与 RULES 长度一致，且不重复', () => {
  const codes = ruleCodes();
  assert.equal(codes.length, RULES.length);
  assert.equal(new Set(codes).size, RULES.length);
});

test('USAGE 里能查到工具名与四条退出码', () => {
  assert.match(api.USAGE, /reloadproof/);
  for (const n of ['0', '1', '2', '3']) assert.match(api.USAGE, new RegExp(`^\\s+${n}\\s`, 'm'));
});
