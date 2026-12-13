import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { normalizeConfig } from '../src/config.mjs';
import { analyzeConfig, AnalyzeError } from '../src/analyze.mjs';
import { verdictOf } from '../src/verdict.mjs';
import { intervalMasks } from '../src/states.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'examples', 'fixtures');

function load(name) {
  const raw = JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'));
  return normalizeConfig(raw);
}

function run(name, opts) {
  return analyzeConfig(load(name), opts);
}

const codes = (r) => r.findings.map((f) => f.code);
const one = (r, code) => {
  const hits = r.findings.filter((f) => f.code === code);
  assert.equal(hits.length, 1, `期望恰好一条 ${code}，实际 ${hits.length} 条：${codes(r).join(',')}`);
  return hits[0];
};

/** 直接构造一份配置，省得为每个用例写夹具文件。 */
function build(over = {}) {
  const base = {
    name: 'inline',
    fields: { a: {}, b: {} },
    invariants: [{ id: 'I1', expr: 'a <= b' }],
    reload: { mode: 'sequential', steps: ['b', 'a'] },
    readers: [{ name: 'r', mode: 'snapshot' }],
    from: { a: 1, b: 2 },
    to: { a: 5, b: 6 },
  };
  return normalizeConfig({ ...base, ...over });
}

// ───────────────────────────── 干净配置

test('cfg-clean：没有任何结论，结论是 proven', () => {
  const r = run('cfg-clean');
  assert.deepEqual(codes(r), []);
  assert.equal(verdictOf(r.findings), 'proven');
});

test('cfg-clean：非二元不变量走穷举路径，也确实求出了安全顺序', () => {
  // I2 是 retries * timeoutMs <= 30000，拆不成先后约束 ⇒ 必须穷举 4! = 24 个排列
  const r = run('cfg-clean');
  assert.equal(r.findings.some((f) => f.code === 'RL044'), false);
  assert.equal(r.findings.some((f) => f.code === 'RL041'), false);
});

test('cfg-bootonly：声明了 bootOnly 的字段不在刷新路径上不算问题', () => {
  const r = run('cfg-bootonly');
  assert.deepEqual(codes(r), []);
  assert.equal(verdictOf(r.findings), 'proven');
});

// ───────────────────────────── 顺序可解性

test('cfg-order：报第一个违规前缀，并给出安全顺序', () => {
  const r = run('cfg-order');
  const rl040 = one(r, 'RL040');
  assert.equal(rl040.detail.step, 1);
  assert.equal(rl040.detail.total, 3);
  assert.deepEqual(rl040.detail.violations.map((v) => v.invariant), ['I1']);
  const rl060 = one(r, 'RL060');
  assert.deepEqual(rl060.detail.order, ['maxReplicas', 'minReplicas', 'timeoutMs']);
  assert.deepEqual(rl060.detail.current, ['minReplicas', 'maxReplicas', 'timeoutMs']);
});

test('cfg-atomic-needed：两个混合态都违规 ⇒ 没有安全顺序，给出必须原子交换的字段集', () => {
  const r = run('cfg-atomic-needed');
  const rl041 = one(r, 'RL041');
  assert.equal(rl041.detail.groups.length, 1);
  assert.deepEqual(rl041.detail.groups[0].fields, ['timeoutMs', 'requestTimeoutMs']);
  assert.equal(rl041.detail.groups[0].edges.length, 2);
  assert.equal(r.findings.some((f) => f.code === 'RL060'), false, '无解时不该再给「安全顺序」');
});

test('cfg-rollback：正序回滚暴露的区间态不在前缀集合里', () => {
  const r = run('cfg-rollback');
  const rl042 = one(r, 'RL042');
  // 写完前 2 个（minReplicas、maxReplicas）后失败，从第 1 个开始撤、撤掉 1 个
  // → 还是新值的只有 maxReplicas。这是区间 [1,2)，**不是后缀**：
  // 后缀（k 恒等于 n）会漏掉「失败发生在中途」的那一整类状态。
  assert.equal(rl042.detail.from, 1);
  assert.equal(rl042.detail.to, 2);
  assert.deepEqual(rl042.detail.state, { minReplicas: 9, maxReplicas: 3, timeoutMs: 1000 });
  assert.deepEqual(rl042.detail.violations.map((v) => v.invariant), ['I1']);
  // 前缀态是安全的 —— 否则这条结论会被 RL040 抢走
  assert.equal(r.findings.some((f) => f.code === 'RL040'), false);
});

test('RL042 扫的状态集合与 intervalMasks 一致 —— 不许再退回「后缀」', () => {
  const order = ['x', 'y', 'z'];
  const loop = [];
  for (let j = 1; j <= order.length; j += 1) {
    for (let k = j; k <= order.length; k += 1) loop.push([...order.slice(j, k)].join('|'));
  }
  const helper = new Set(intervalMasks(order).map((s) => [...s].join('|')));
  for (const key of loop) assert.ok(helper.has(key), `分析器扫的 ${key} 不在 intervalMasks 里`);
  // 关键反例：{y} 是区间 [1,2)。把它当后缀只会得到 [1,3) = {y,z}，两者不是一回事。
  assert.ok(loop.includes('y'), '区间 [1,2) 必须是可达状态之一');
  assert.ok(loop.includes('y|z'), '区间 [1,3) 也必须是');
});

test('逆序回滚不报 RL042（默认值就是安全的）', () => {
  const raw = JSON.parse(readFileSync(join(FIX, 'cfg-rollback.json'), 'utf8'));
  raw.reload.rollbackOrder = 'reverse';
  const r = analyzeConfig(normalizeConfig(raw));
  assert.equal(r.findings.some((f) => f.code === 'RL042'), false);
  assert.deepEqual(codes(r), []);
});

// ───────────────────────────── 读者可观测集合

test('cfg-perfield：无序逐字段读者看到 2^n 个混合态', () => {
  const r = run('cfg-perfield');
  const rl030 = one(r, 'RL030');
  assert.equal(rl030.detail.reader, 'metrics');
  assert.equal(rl030.detail.basis, 'unordered');
  assert.equal(rl030.detail.observable, 4);
  assert.equal(rl030.detail.extra, 1);
  assert.deepEqual(rl030.detail.first.violations, ['I1']);
});

test('cfg-ordered：读顺序与写顺序相同时，能看到前缀之外的违规态', () => {
  const r = run('cfg-ordered');
  const rl031 = one(r, 'RL031');
  assert.equal(rl031.detail.extra, 1);
  assert.equal(rl031.detail.observable, 4);
});

test('cfg-ordered-safe：同一个配置，只把读顺序反过来就不违规了', () => {
  // 这是整个项目最反直觉的一条：逐字段读不一定坏，坏的是「读的顺序让坏组合真的出现」。
  const r = run('cfg-ordered-safe');
  assert.equal(r.findings.some((f) => f.code === 'RL031'), false);
  assert.deepEqual(codes(r), ['RL050']);
});

test('逐字段读者在所有可达态都合规时，不报 RL030（误报比漏报更致命）', () => {
  const r = analyzeConfig(
    build({
      readers: [{ name: 'r', mode: 'per-field' }],
      from: { a: 1, b: 10 },
      to: { a: 2, b: 20 },
    }),
  );
  assert.deepEqual(codes(r), []);
});

// ───────────────────────────── 刷新路径

test('cfg-stale：会变但不在刷新路径上的字段被报出来', () => {
  const r = run('cfg-stale');
  const rl021 = one(r, 'RL021');
  assert.deepEqual(rl021.detail.fields, ['timeoutMs', 'retries']);
});

test('取值没变的字段不在刷新路径上不算问题', () => {
  const r = analyzeConfig(
    build({
      fields: { a: {}, b: {}, c: {} },
      reload: { mode: 'sequential', steps: ['b', 'a'] },
      from: { a: 1, b: 2, c: 3 },
      to: { a: 5, b: 6, c: 3 },
    }),
  );
  assert.equal(r.findings.some((f) => f.code === 'RL021'), false);
});

test('bootOnly 字段出现在刷新步骤里 → RL024；改了 bootOnly 字段 → RL025', () => {
  const r1 = analyzeConfig(
    build({
      fields: { a: {}, b: { bootOnly: true } },
      reload: { mode: 'sequential', steps: ['b', 'a'] },
    }),
  );
  assert.deepEqual(codes(r1), ['RL024']);

  const r2 = analyzeConfig(
    build({
      fields: { a: {}, b: { bootOnly: true } },
      reload: { mode: 'sequential', steps: ['a'] },
    }),
  );
  // b 是 bootOnly 却改了取值 → 它永远不会被刷新，刷新结束后停在 a=5,b=2，
  // 本身就违反 a<=b。这时该修的是刷新路径（把 b 加回去），不是顺序，
  // 所以 RL040 只报「最终态」，不再往下做顺序分析。
  assert.deepEqual(codes(r2), ['RL025', 'RL040']);
  assert.equal(one(r2, 'RL040').detail.final, true);
});

test('cfg-atomic-mode：声明原子交换却给了 steps，且失败处理无意义', () => {
  const r = run('cfg-atomic-mode');
  assert.deepEqual(codes(r), ['RL020', 'RL023']);
  assert.equal(r.findings.some((f) => f.code === 'RL040'), false, '原子交换没有中间态');
  assert.equal(r.findings.some((f) => f.code === 'RL041'), false);
});

// ───────────────────────────── 不变量自身

test('cfg-undeclared：引用未声明字段 → undecidable，结论 inconclusive', () => {
  const r = run('cfg-undeclared');
  const rl012 = one(r, 'RL012');
  assert.deepEqual(rl012.detail.undeclared, ['cacheSize']);
  assert.equal(verdictOf(r.findings), 'inconclusive');
});

test('cfg-vacuous：不引用任何字段的不变量被报出来', () => {
  const r = run('cfg-vacuous');
  const rl014 = one(r, 'RL014');
  assert.equal(rl014.detail.invariant, 'I2');
});

test('cfg-expr-error：表达式解析失败 → undecidable', () => {
  const r = run('cfg-expr-error');
  const rl013 = one(r, 'RL013');
  assert.match(rl013.headline, /解析失败/);
  assert.equal(verdictOf(r.findings), 'inconclusive');
});

test('旧配置违反不变量 → RL010；新配置违反 → RL011', () => {
  const r1 = analyzeConfig(build({ from: { a: 9, b: 2 } }));
  assert.deepEqual(codes(r1), ['RL010']);

  const r2 = analyzeConfig(build({ to: { a: 9, b: 2 } }));
  assert.deepEqual(codes(r2), ['RL011']);
});

test('端点不成立时不参与转换分析 —— 否则会给出「没有安全顺序」的假结论', () => {
  // to 违反 a<=b：最终态必然违规，但那是 RL011 的事，不是「顺序没调好」
  const r = analyzeConfig(build({ to: { a: 9, b: 2 } }));
  assert.equal(r.findings.some((f) => f.code === 'RL041'), false);
  assert.equal(r.findings.some((f) => f.code === 'RL040'), false);
});

test('求值期报错（除零）也归到 RL013', () => {
  const r = analyzeConfig(
    build({
      invariants: [{ id: 'I1', expr: 'a / (b - 2) > 0' }],
      // 起点 b=2 让分母真的为 0 —— 上一版写 b=3，两个端点都不除零，用例是空转的。
      from: { a: 1, b: 2 },
      to: { a: 5, b: 6 },
    }),
  );
  const rl013 = one(r, 'RL013');
  assert.match(rl013.headline, /求值失败/);
});

// ───────────────────────────── 规模与弃权

test('非二元不变量 + 字段数超限 → RL044（弃权，不猜）', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const fields = Object.fromEntries(names.map((n) => [n, {}]));
  const from = Object.fromEntries(names.map((n) => [n, 1]));
  const to = Object.fromEntries(names.map((n) => [n, 2]));
  const r = analyzeConfig(
    build({
      fields,
      invariants: [{ id: 'I1', expr: 'a * b <= 100' }],
      reload: { mode: 'sequential', steps: [...names].reverse() },
      from,
      to,
    }),
  );
  assert.equal(codes(r).includes('RL044'), true);
  assert.equal(verdictOf(r.findings), 'inconclusive');
});

test('穷举路径真的会报「找遍了都没有」', () => {
  const r = analyzeConfig(
    build({
      fields: { a: {}, b: {} },
      // 两个混合态都不成立：(a新,b旧)=(3,3) 和 (a旧,b新)=(1,1) 都不等于 4。
      // 上一版用 a*b<=4，[a,b] 的中间态 (2,2) 恰好成立，其实有解，走的是 RL060。
      invariants: [{ id: 'I1', expr: 'a + b == 4' }],
      reload: { mode: 'sequential', steps: ['a', 'b'] },
      from: { a: 1, b: 3 },
      to: { a: 3, b: 1 },
    }),
  );
  const rl041 = one(r, 'RL041');
  assert.equal(rl041.detail.exhaustive, true);
  assert.equal(rl041.detail.tried, 2);
});

test('同时刷新的字段超过 16 个 → AnalyzeError，不退化成抽样', () => {
  const names = Array.from({ length: 17 }, (_, i) => `f${i}`);
  const fields = Object.fromEntries(names.map((n) => [n, {}]));
  const from = Object.fromEntries(names.map((n) => [n, 1]));
  const to = Object.fromEntries(names.map((n) => [n, 2]));
  assert.throws(
    () =>
      analyzeConfig(
        build({
          fields,
          invariants: [{ id: 'I1', expr: 'f0 <= f1' }],
          reload: { mode: 'sequential', steps: names },
          from,
          to,
        }),
      ),
    AnalyzeError,
  );
});

// ───────────────────────────── 因果序与覆盖

test('结论按 causeOrder 排序：最上游的排第一', () => {
  const r = run('cfg-atomic-mode');
  assert.deepEqual(codes(r), ['RL020', 'RL023']);
  const r2 = run('cfg-ordered');
  assert.deepEqual(codes(r2), ['RL031', 'RL050']);
});

test('RL030 排在 RL040 之前（读者的可见性比顺序更上游）', () => {
  const r = analyzeConfig(
    build({
      fields: { a: {}, b: {}, c: {} },
      // 不变量必须把三个字段全用上：只要有一个字段没进不变量，它就会被投影掉，
      // {a,c} 投影成 {a} 又变回前缀态，RL030 就没得报了。
      invariants: [{ id: 'I1', expr: 'a <= b + c' }],
      readers: [{ name: 'r', mode: 'per-field' }],
      // {a} 是前缀态（→ RL040），{a,c} 不是（→ RL030）。
      reload: { mode: 'sequential', steps: ['a', 'b', 'c'] },
      from: { a: 2, b: 8, c: 1 },
      to: { a: 10, b: 12, c: 0 },
    }),
  );
  const order = codes(r);
  assert.equal(order.includes('RL030'), true);
  assert.equal(order.includes('RL040'), true);
  assert.ok(order.indexOf('RL030') < order.indexOf('RL040'), `实际顺序：${order.join(',')}`);
});

test('没有读者的字段 → RL050，一条结论列出全部', () => {
  const r = analyzeConfig(
    build({
      fields: { a: {}, b: {}, c: {} },
      readers: [{ name: 'r', mode: 'per-field', reads: ['a', 'b'] }],
      from: { a: 1, b: 2, c: 3 },
      to: { a: 5, b: 6, c: 4 },
    }),
  );
  const rl050 = one(r, 'RL050');
  assert.deepEqual(rl050.detail.fields, ['c']);
});

test('observations 只在显式要求时返回（避免每次 check 都背着一份大表）', () => {
  const plain = run('cfg-perfield');
  assert.equal('observations' in plain, false);
  const withObs = run('cfg-perfield', { observations: true });
  assert.equal(withObs.observations.length, 1);
  assert.equal(withObs.observations[0].states.length, 4);
  assert.deepEqual(withObs.observations[0].invariants, ['I1']);
});

test('每条规则都至少有一个发射点 —— 用一张表把「有没有被覆盖」钉死', () => {
  // 这里只断言「这些码在测试里都出现过」，真正的静态发射点检查在 scripts/check-rules-sync.mjs。
  const seen = new Set();
  for (const f of ['cfg-clean', 'cfg-order', 'cfg-atomic-needed', 'cfg-perfield', 'cfg-ordered',
    'cfg-ordered-safe', 'cfg-stale', 'cfg-bootonly', 'cfg-rollback', 'cfg-atomic-mode',
    'cfg-undeclared', 'cfg-vacuous', 'cfg-expr-error']) {
    for (const c of codes(run(f))) seen.add(c);
  }
  for (const c of ['RL012', 'RL013', 'RL014', 'RL020', 'RL021', 'RL023', 'RL030', 'RL031',
    'RL040', 'RL041', 'RL042', 'RL050', 'RL060']) {
    assert.equal(seen.has(c), true, `夹具没有覆盖到 ${c}`);
  }
});
