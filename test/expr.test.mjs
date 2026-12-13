import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ExprError,
  tokenize,
  parse,
  evalExpr,
  collectFields,
  conjuncts,
  isBinaryFieldCompare,
  formatAst,
} from '../src/expr.mjs';

test('词法：数字 / 标识符 / 运算符 / 空白', () => {
  const t = tokenize('a1 <= 2.5 && b != -3');
  assert.deepEqual(
    t.map((x) => [x.k, x.v]),
    [
      ['id', 'a1'],
      ['op', '<='],
      ['num', 2.5],
      ['op', '&&'],
      ['id', 'b'],
      ['op', '!='],
      ['op', '-'],
      ['num', 3],
      ['eof', ''],
    ],
  );
});

test('词法：空表达式与非法字符报错', () => {
  assert.throws(() => tokenize(''), ExprError);
  assert.throws(() => tokenize('   '), ExprError);
  assert.throws(() => tokenize('a $ b'), /无法识别的字符/);
  assert.throws(() => tokenize('1.'), /小数点后没有数字/);
});

test('语法：优先级 —— && 比 || 紧，算术比比较紧', () => {
  assert.equal(formatAst(parse('a || b && c')), '(a || (b && c))');
  assert.equal(formatAst(parse('a + b * c > d')), '((a + (b * c)) > d)');
  assert.equal(formatAst(parse('!a && b')), '(!a && b)');
  assert.equal(formatAst(parse('-(a + b) < 0')), '(-(a + b) < 0)');
});

test('语法：比较非结合 —— a < b < c 必须报错', () => {
  assert.throws(() => parse('a < b < c'), /表达式末尾有多余内容/);
});

test('语法：括号与不完整表达式', () => {
  assert.equal(formatAst(parse('((a))')), 'a');
  assert.throws(() => parse('a <='), /表达式不完整/);
  assert.throws(() => parse('(a'), /表达式不完整|期望 \)/);
  assert.throws(() => parse('a)'), /表达式末尾有多余内容/);
});

test('求值：比较与逻辑', () => {
  const v = { a: 3, b: 5 };
  assert.equal(evalExpr(parse('a < b'), v), true);
  assert.equal(evalExpr(parse('a >= b'), v), false);
  assert.equal(evalExpr(parse('a == 3 && b == 5'), v), true);
  assert.equal(evalExpr(parse('a != 3 || b == 5'), v), true);
  assert.equal(evalExpr(parse('!(a == 3)'), v), false);
});

test('求值：算术与除零', () => {
  const v = { retries: 4, timeoutMs: 1000 };
  assert.equal(evalExpr(parse('retries * timeoutMs'), v), 4000);
  assert.equal(evalExpr(parse('retries * timeoutMs <= 30000'), v), true);
  assert.equal(evalExpr(parse('timeoutMs / retries'), v), 250);
  assert.equal(evalExpr(parse('timeoutMs % retries'), v), 0);
  assert.throws(() => evalExpr(parse('timeoutMs / (retries - 4)'), v), /除零/);
  assert.throws(() => evalExpr(parse('timeoutMs % (retries - 4)'), v), /对零取模/);
});

test('求值：短路 —— 左侧已决定时右侧不该炸掉', () => {
  const v = { a: 1, b: 0 };
  assert.equal(evalExpr(parse('a == 1 || b / 0 > 1'), v), true);
  assert.equal(evalExpr(parse('a == 2 && b / 0 > 1'), v), false);
});

test('求值：类型不匹配报错，不静默转成 0 或 false', () => {
  assert.throws(() => evalExpr(parse('a + 1'), { a: true }), /不是有限数值/);
  assert.throws(() => evalExpr(parse('a && b'), { a: 1, b: true }), /不是布尔值/);
  assert.throws(() => evalExpr(parse('!a'), { a: 1 }), /只能作用于布尔值/);
  assert.throws(() => evalExpr(parse('a < 1'), { a: true }), /不是有限数值/);
});

test('求值：缺字段与非有限值报错', () => {
  assert.throws(() => evalExpr(parse('a < 1'), {}), /字段 a 没有取值/);
  assert.throws(() => evalExpr(parse('a < 1'), { a: Number.NaN }), /不是有限数值/);
  assert.throws(() => evalExpr(parse('a < 1'), { a: Infinity }), /不是有限数值/);
});

test('结构：collectFields 按首次出现顺序、去重', () => {
  assert.deepEqual(collectFields(parse('b + a * b <= c')), ['b', 'a', 'c']);
  assert.deepEqual(collectFields(parse('1 < 2')), []);
});

test('结构：conjuncts 只拆顶层 &&，不展开括号里的 ||', () => {
  assert.equal(conjuncts(parse('a < b')).length, 1);
  assert.equal(conjuncts(parse('a < b && c > d')).length, 2);
  assert.equal(conjuncts(parse('a < b && c > d && e == f')).length, 3);
  assert.equal(conjuncts(parse('(a < b || c > d) && e == f')).length, 2);
  assert.equal(conjuncts(parse('a < b || c > d')).length, 1);
});

test('结构：isBinaryFieldCompare 只认字段与字段/常量之间的单层比较', () => {
  assert.equal(isBinaryFieldCompare(parse('a < b')), true);
  assert.equal(isBinaryFieldCompare(parse('a <= 5')), true);
  assert.equal(isBinaryFieldCompare(parse('5 <= a')), true);
  assert.equal(isBinaryFieldCompare(parse('a == b')), true);
  // 左侧是算术表达式 —— 拆不成一条先后约束
  assert.equal(isBinaryFieldCompare(parse('a * b <= 30000')), false);
  assert.equal(isBinaryFieldCompare(parse('a + 1 <= b')), false);
  // 两侧都是常量
  assert.equal(isBinaryFieldCompare(parse('1 < 2')), false);
  // 逻辑运算不是比较
  assert.equal(isBinaryFieldCompare(parse('a && b')), false);
  assert.equal(isBinaryFieldCompare(parse('a')), false);
});
