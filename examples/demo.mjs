#!/usr/bin/env node
/**
 * 多场景走查。每个场景都是一次真实的翻车方式，断言到具体 ruleId / 结论 / 屏幕上那一行。
 *
 * 这里不放「非空断言」：只要断的是 `findings.length > 0`，规则改错了也照样绿。
 */

import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.mjs';
import { analyzeConfig } from '../src/analyze.mjs';
import { verdictOf, exitOf } from '../src/verdict.mjs';
import { renderCheck, renderOrder, renderTrace } from '../src/report.mjs';

const cfg = (o) => normalizeConfig(o);

let n = 0;
let asserted = 0;
let failed = 0;

function section(title) {
  n += 1;
  console.log('');
  console.log('─'.repeat(72));
  console.log(`场景 ${n}：${title}`);
  console.log('─'.repeat(72));
}

function check(label, fn) {
  asserted += 1;
  try {
    fn();
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${label}`);
    console.log(`    ${e.message.split('\n').slice(0, 4).join('\n    ')}`);
  }
}

const codes = (r) => r.findings.map((f) => f.code);
const get = (r, c) => r.findings.find((f) => f.code === c);

// ─────────────────────────────────────────────────────────────────────────────
section('双写重命名：怎么调顺序都没用，只能原子交换');

const r1 = analyzeConfig(
  cfg({
    name: 'gateway-rename',
    fields: { timeoutMs: {}, requestTimeoutMs: {} },
    invariants: [{ id: 'I1', expr: 'timeoutMs == requestTimeoutMs' }],
    reload: { mode: 'sequential', steps: ['timeoutMs', 'requestTimeoutMs'], onFailure: 'abort' },
    readers: [{ name: 'proxy', mode: 'snapshot' }],
    from: { timeoutMs: 3000, requestTimeoutMs: 3000 },
    to: { timeoutMs: 5000, requestTimeoutMs: 5000 },
  }),
);
console.log(renderCheck(r1));

check('结论 violated，退出码 1', () => {
  assert.equal(verdictOf(r1.findings), 'violated');
  assert.equal(exitOf(verdictOf(r1.findings)), 1);
});
check('先报 RL040（写第 1 步就破），再报 RL041（不存在任何顺序）', () => {
  assert.deepEqual(codes(r1), ['RL040', 'RL041']);
});
check('RL041 的原子交换集合恰好是这两个字段', () => {
  assert.deepEqual(get(r1, 'RL041').detail.groups.map((g) => g.fields), [['timeoutMs', 'requestTimeoutMs']]);
});
check('两条边方向相反 —— 这就是「成环」的证据', () => {
  const edges = get(r1, 'RL041').detail.groups[0].edges;
  assert.deepEqual(
    edges.map((e) => `${e.before}->${e.after}`),
    ['requestTimeoutMs->timeoutMs', 'timeoutMs->requestTimeoutMs'],
  );
});
check('屏幕上必须说清「不存在安全的写入顺序」', () => {
  assert.match(renderOrder(r1), /^不存在安全的写入顺序。必须原子交换的字段集合：$/m);
});
check('走归约路径时不能声称穷举过（exhaustive 这个键压根不该出现）', () => {
  assert.equal('exhaustive' in get(r1, 'RL041').detail, false);
});

// ─────────────────────────────────────────────────────────────────────────────
section('顺序写反了，但能救：给出安全顺序，而且它真的安全');

const reorder = cfg({
  name: 'pool-resize',
  fields: { minReplicas: {}, maxReplicas: {}, timeoutMs: {} },
  invariants: [{ id: 'I1', expr: 'minReplicas <= maxReplicas' }],
  reload: { mode: 'sequential', steps: ['minReplicas', 'maxReplicas', 'timeoutMs'] },
  readers: [{ name: 'scaler', mode: 'snapshot' }],
  from: { minReplicas: 2, maxReplicas: 8, timeoutMs: 1000 },
  to: { minReplicas: 10, maxReplicas: 12, timeoutMs: 1000 },
});

const r2 = analyzeConfig(reorder);
console.log(renderCheck(r2));

check('RL040 指出第 1 步就破（10 个最小副本 vs 8 个最大副本）', () => {
  const rl = get(r2, 'RL040');
  assert.equal(rl.detail.step, 1);
  assert.deepEqual(rl.detail.violations.map((v) => v.invariant), ['I1']);
});
check('RL060 给出安全顺序：先放大上限，再抬下限', () => {
  const rl = get(r2, 'RL060');
  assert.deepEqual(rl.detail.order, ['maxReplicas', 'minReplicas']);
  assert.deepEqual(rl.detail.current, ['minReplicas', 'maxReplicas']);
});
check('timeoutMs 取值没变，所以它不参与顺序 —— 顺序里只有会变的字段', () => {
  assert.deepEqual(r2.order, ['minReplicas', 'maxReplicas']);
  assert.deepEqual(r2.steps, ['minReplicas', 'maxReplicas', 'timeoutMs']);
  assert.match(renderCheck(r2), /声明的步骤里还有 timeoutMs，取值没变/);
});
check('安全顺序确实是安全的 —— 自己验一遍，不靠工具自证', () => {
  const mask = new Set();
  for (const f of get(r2, 'RL060').detail.order) {
    mask.add(f);
    const s = Object.fromEntries(
      Object.keys(reorder.from).map((k) => [k, mask.has(k) ? reorder.to[k] : reorder.from[k]]),
    );
    assert.ok(s.minReplicas <= s.maxReplicas, `前缀 ${[...mask].join('+')} 破了：${JSON.stringify(s)}`);
  }
});
check('屏幕上把两个顺序并排印出来', () => {
  const text = renderOrder(r2);
  assert.match(text, /^当前顺序：minReplicas → maxReplicas$/m);
  assert.match(text, /^安全顺序：maxReplicas → minReplicas$/m);
  assert.match(text, /全部 3 个前缀态都不违反任何不变量。/);
});

// ─────────────────────────────────────────────────────────────────────────────
section('最阴的一种：写入顺序挑不出毛病，但读者能读到「不存在的前缀」');

const perfield = cfg({
  name: 'cache-sizer',
  fields: { maxEntries: {}, maxBytes: {} },
  invariants: [{ id: 'I1', expr: 'maxEntries * 512 <= maxBytes' }],
  // 先放大上限，再抬条目数 —— 这个写入顺序的前缀态全都安全。
  reload: { mode: 'sequential', steps: ['maxBytes', 'maxEntries'] },
  readers: [{ name: 'evictor', mode: 'per-field' }],
  from: { maxEntries: 100, maxBytes: 102400 },
  to: { maxEntries: 400, maxBytes: 409600 },
});

const r3 = analyzeConfig(perfield, { observations: true });
console.log(renderCheck(r3));

check('写入顺序本身没问题：既不报 RL040，也不报 RL041', () => {
  assert.equal(codes(r3).includes('RL040'), false);
  assert.equal(codes(r3).includes('RL041'), false);
  assert.equal(codes(r3).includes('RL060'), false, '当前顺序本来就是安全的，RL060 不该多嘴');
});
check('但 RL030 报出来了：读者逐字段读、顺序不固定', () => {
  const rl = get(r3, 'RL030');
  assert.equal(rl.detail.basis, 'unordered');
  assert.equal(rl.detail.observable, 4);
  assert.equal(rl.detail.extra, 1);
});
check('屏幕上说清「改写入顺序救不了它」', () => {
  assert.match(renderCheck(r3), /改写入顺序救不了它/);
});
check('那个坏状态是「条目数已抬、上限还是旧值」—— 不可能来自任何前缀', () => {
  const rl = get(r3, 'RL030');
  assert.match(rl.lines.join('\n'), /maxEntries=400\* maxBytes=102400/);
});
check('trace 里 ✓ 和 ✗ 都出现，且总数是 2^2', () => {
  const text = renderTrace(r3);
  assert.match(text, /逐字段读 · 无固定顺序/);
  assert.equal(text.split('\n').filter((l) => /^ {2}[✓✗] /.test(l)).length, 4);
  assert.equal(/^ {2}✗ /m.test(text), true);
});

// ─────────────────────────────────────────────────────────────────────────────
section('静默失效：字段根本不在刷新路径上，日志里一切正常');

const stale = {
  name: 'billing-worker',
  fields: { maxReplicas: {}, minReplicas: {}, timeoutMs: {}, retries: {} },
  invariants: [{ id: 'I1', expr: 'minReplicas <= maxReplicas' }],
  reload: { mode: 'sequential', steps: ['maxReplicas', 'minReplicas'] },
  readers: [{ name: 'worker', mode: 'snapshot' }],
  from: { maxReplicas: 4, minReplicas: 2, timeoutMs: 30000, retries: 3 },
  to: { maxReplicas: 8, minReplicas: 4, timeoutMs: 5000, retries: 5 },
};

const r4 = analyzeConfig(cfg(stale));
console.log(renderCheck(r4));

check('RL021 把两个漏掉的字段都点名', () => {
  assert.deepEqual(get(r4, 'RL021').detail.fields, ['timeoutMs', 'retries']);
});
check('屏幕上说清「没有报错、没有告警，只有行为和配置对不上」', () => {
  assert.match(renderCheck(r4), /没有报错、没有告警/);
});
check('而且给了出路：真该只在启动时读，就标 bootOnly', () => {
  assert.match(renderCheck(r4), /bootOnly: true/);
});
check('把这两个字段标成 bootOnly 之后这条结论消失（不是靠调顺序消失的）', () => {
  const fixed = cfg({
    ...stale,
    fields: { maxReplicas: {}, minReplicas: {}, timeoutMs: { bootOnly: true }, retries: { bootOnly: true } },
  });
  assert.equal(codes(analyzeConfig(fixed)).includes('RL021'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
section('回滚也会翻车：写到一半失败再正序撤销，会露出一个区间态');

const rollback = {
  name: 'scheduler',
  fields: { a: {}, b: {} },
  invariants: [{ id: 'I1', expr: 'a <= b' }],
  reload: { mode: 'sequential', steps: ['b', 'a'], onFailure: 'rollback', rollbackOrder: 'forward' },
  readers: [{ name: 'loop', mode: 'snapshot' }],
  from: { a: 3, b: 4 },
  to: { a: 5, b: 6 },
};

const r5 = analyzeConfig(cfg(rollback));
console.log(renderCheck(r5));

check('前缀态全是安全的 —— 否则这条结论会被 RL040 抢走', () => {
  assert.equal(codes(r5).includes('RL040'), false);
});
check('RL042 指出：写完两个后失败、撤掉第 1 个，第 2 个字段还是新值', () => {
  const rl = get(r5, 'RL042');
  assert.equal(rl.detail.from, 1);
  assert.equal(rl.detail.to, 2);
  assert.deepEqual(rl.detail.state, { a: 5, b: 4 });
  assert.match(rl.headline, /区间态/);
});
check('屏幕上给出正解：回滚必须逆序撤销', () => {
  assert.match(renderCheck(r5), /回滚必须逆序撤销：先撤最后写的那一个/);
});
check('改成 reverse 之后这条结论消失', () => {
  const fixed = cfg({ ...rollback, reload: { ...rollback.reload, rollbackOrder: 'reverse' } });
  assert.deepEqual(codes(analyzeConfig(fixed)), []);
});

// ─────────────────────────────────────────────────────────────────────────────
section('算不出来就说算不出来：退出码 3，不是 1，也不是 0');

const r6 = analyzeConfig(
  cfg({
    name: 'mystery',
    fields: { maxReplicas: {}, minReplicas: {} },
    invariants: [
      { id: 'I1', expr: 'minReplicas <= maxReplicas' },
      { id: 'I2', expr: 'cacheSize >= 1024' },
    ],
    reload: { mode: 'sequential', steps: ['maxReplicas', 'minReplicas'] },
    readers: [{ name: 'scaler', mode: 'snapshot' }],
    from: { maxReplicas: 4, minReplicas: 2 },
    to: { maxReplicas: 8, minReplicas: 4 },
  }),
);
console.log(renderCheck(r6));

check('RL012 指出未声明的字段，结论 inconclusive，退出码 3', () => {
  assert.deepEqual(get(r6, 'RL012').detail.undeclared, ['cacheSize']);
  assert.equal(verdictOf(r6.findings), 'inconclusive');
  assert.equal(exitOf(verdictOf(r6.findings)), 3);
});
check('剩下的不变量照样检查了 —— 弃权只针对算不出来的那一条', () => {
  assert.equal(get(r6, 'RL012').detail.invariant, 'I2');
  assert.equal(r6.order.length, 2, 'I1 还能算，顺序分析照做');
});
check('order 在这种情况下不许说「安全」', () => {
  const text = renderOrder(r6);
  assert.match(text, /^证据不可信：1 条不变量算不出来/m);
  assert.equal(text.includes('这个顺序是安全的'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('');
console.log('─'.repeat(72));
if (failed === 0) {
  console.log(`${n} 个场景、${asserted} 组断言全部通过。`);
} else {
  console.log(`${asserted} 组断言里有 ${failed} 组失败。`);
  process.exitCode = 1;
}
