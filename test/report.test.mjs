import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { normalizeConfig } from '../src/config.mjs';
import { analyzeConfig } from '../src/analyze.mjs';
import { RULES } from '../src/rules.mjs';
import {
  renderCheck,
  renderJson,
  renderRules,
  renderExplain,
  renderTrace,
  renderOrder,
} from '../src/report.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'examples', 'fixtures');

const FIXTURES = [
  'cfg-clean',
  'cfg-order',
  'cfg-atomic-needed',
  'cfg-perfield',
  'cfg-ordered',
  'cfg-ordered-safe',
  'cfg-stale',
  'cfg-bootonly',
  'cfg-rollback',
  'cfg-atomic-mode',
  'cfg-undeclared',
  'cfg-vacuous',
  'cfg-expr-error',
];

function run(name, opts) {
  const raw = JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'));
  return analyzeConfig(normalizeConfig(raw), opts);
}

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

// ───────────────────────────── renderCheck

test('renderCheck：干净配置的每一行都精确', () => {
  const text = renderCheck(run('cfg-clean'));
  assert.equal(
    text,
    [
      'reloadproof 0.1.0 · api-gateway · sequential',
      '',
      '结论：proven（critical 0 / error 0 / warn 0 / info 0 / undecidable 0）',
      '刷新顺序：maxReplicas → minReplicas → timeoutMs → retries',
      '',
      '没有发现问题。',
      '',
      '这不是「什么都没检查」：全部可达中间态都被逐一验证过，一个都没违反不变量。',
    ].join('\n'),
  );
});

test('计数行里的五个数字之和，必须等于正文里 [N] 的条数', () => {
  // 计数行与正文是两处独立生成的，漂移不会报错、不会改退出码，只会让屏幕自相矛盾。
  for (const name of FIXTURES) {
    const r = run(name);
    const text = renderCheck(r);
    const m = text.match(/结论：\w+（critical (\d+) \/ error (\d+) \/ warn (\d+) \/ info (\d+) \/ undecidable (\d+)）/);
    assert.ok(m, `${name} 的计数行格式变了`);
    const sum = m.slice(1, 6).reduce((a, b) => a + Number(b), 0);
    const rows = text.split('\n').filter((l) => /^\[\d+\] RL\d{3} /.test(l));
    assert.equal(rows.length, sum, `${name}：计数行说 ${sum} 条，正文列了 ${rows.length} 条`);
    assert.equal(rows.length, r.findings.length);
    // 编号必须从 1 连续到 N —— 跳号会让「[2] 说的是哪条」失去参照。
    rows.forEach((l, i) => assert.ok(l.startsWith(`[${i + 1}] `), `${name} 编号不连续：${l}`));
  }
});

test('renderCheck：每条结论的正文都缩进 4 个空格，且不留空行', () => {
  const text = renderCheck(run('cfg-stale'));
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith('[1] '));
  assert.ok(start > 0);
  let i = start + 1;
  let seen = 0;
  while (i < lines.length && !lines[i].startsWith('提示：')) {
    const l = lines[i];
    if (l === '') {
      i += 1;
      continue;
    }
    assert.ok(l.startsWith('    ') && !l.startsWith('     '), `正文行缩进不对：${JSON.stringify(l)}`);
    seen += 1;
    i += 1;
  }
  assert.ok(seen >= 2, '至少要有两行正文，否则这条断言是空转的');
});

test('renderCheck：声明的步骤里取值没变的字段，不能从顺序行里凭空消失', () => {
  const text = renderCheck(run('cfg-stale'));
  assert.match(text, /^刷新顺序：maxReplicas（声明的步骤里还有 minReplicas，取值没变）$/m);
});

test('renderCheck：会变却没被刷新的字段单独一行列出', () => {
  const text = renderCheck(run('cfg-stale'));
  assert.match(text, /^不会被刷新但取值变了：timeoutMs、retries$/m);
});

test('renderCheck：原子交换不印逐字段顺序', () => {
  const text = renderCheck(run('cfg-atomic-mode'));
  assert.match(text, /^刷新顺序：（原子交换，没有逐字段顺序）$/m);
});

test('renderCheck：一个字段都不变时也要有话说，不能印空箭头', () => {
  const text = renderCheck(analyzeConfig(build({ from: { a: 1, b: 2 }, to: { a: 1, b: 2 } })));
  assert.match(text, /^刷新顺序：（没有会变的字段）$/m);
  assert.equal(text.includes('→'), false, '没有会变的字段就不该出现箭头');
});

test('renderCheck：有结论时结尾给 explain 的提示，没结论时不给', () => {
  assert.match(renderCheck(run('cfg-stale')), /提示：`reloadproof explain <规则码>`/);
  assert.equal(renderCheck(run('cfg-clean')).includes('提示：'), false);
});

// ───────────────────────────── renderRules / renderExplain

test('renderRules：头行的条数就是 RULES 的长度', () => {
  const text = renderRules();
  const lines = text.split('\n');
  assert.equal(lines[0], `reloadproof 0.1.0 · 共 ${RULES.length} 条规则`);
  const rows = lines.filter((l) => /^RL\d{3}  \w/.test(l));
  assert.equal(rows.length, RULES.length, '规则表的行数必须等于规则数');
  assert.equal(new Set(rows.map((l) => l.slice(0, 5))).size, RULES.length, '不能有重复规则码');
});

test('renderRules：按 causeOrder 排，不按编号排', () => {
  const rows = renderRules()
    .split('\n')
    .filter((l) => /^RL\d{3}  \w/.test(l));
  const codes = rows.map((l) => l.slice(0, 5));
  // 基准必须是「按 causeOrder 排序后的 RULES」，而不是「编号排序后的结果」。
  // 本项目里两者恰好一致 —— 所以不能靠 notDeepEqual(编号序) 来证明它排过。
  const expected = [...RULES].sort((a, b) => a.causeOrder - b.causeOrder).map((r) => r.code);
  assert.deepEqual(codes, expected);
  const byCode = new Map(RULES.map((r) => [r.code, r]));
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(
      byCode.get(codes[i]).causeOrder > byCode.get(codes[i - 1]).causeOrder,
      `第 ${i + 1} 行的 causeOrder 没有严格递增`,
    );
  }
});

test('renderExplain：三段结构齐全', () => {
  const text = renderExplain('RL040');
  assert.match(text, /^RL040 · critical · /m);
  assert.match(text, /^为什么算问题：$/m);
  assert.match(text, /^怎么修：$/m);
  const rule = RULES.find((r) => r.code === 'RL040');
  assert.ok(text.includes(rule.why), 'why 必须原文出现，不能截断');
  assert.ok(text.includes(rule.fix), 'fix 必须原文出现，不能截断');
});

test('renderExplain：未知规则码返回 null，不抛错也不编一段出来', () => {
  assert.equal(renderExplain('RL999'), null);
  assert.equal(renderExplain('rl040'), null);
  assert.equal(renderExplain(''), null);
});

test('renderExplain：18 条规则全都解释得出来', () => {
  for (const r of RULES) {
    const text = renderExplain(r.code);
    assert.ok(text && text.includes(r.title), `${r.code} 解释不出来`);
  }
});

// ───────────────────────────── renderTrace

test('renderTrace：每个可观测状态占一行，✓/✗ 的个数与统计行对得上', () => {
  const r = run('cfg-ordered', { observations: true });
  const text = renderTrace(r);
  const ob = r.observations[0];
  assert.match(text, /^  可观测状态 4 个，其中 1 个违反不变量$/m);
  const marks = text.split('\n').filter((l) => /^ {2}[✓✗] /.test(l));
  assert.equal(marks.length, ob.states.length);
  assert.equal(marks.filter((l) => l.startsWith('  ✗ ')).length, 1);
  // 状态文本与违规名单必须来自 observations，不能是渲染器自己拼的
  const bad = ob.states.find((s) => s.violations.length > 0);
  assert.ok(text.includes(bad.state), '状态串必须原文出现');
  assert.match(text, new RegExp(`✗ ${bad.state.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}  违反 ${bad.violations.join('、')}`));
});

test('renderTrace：basis 有中文说明，不把英文枚举直接甩给用户', () => {
  const text = renderTrace(run('cfg-perfield', { observations: true }));
  assert.match(text, /逐字段读 · 无固定顺序/);
  assert.equal(text.includes('unordered'), false, 'basis 枚举值不该出现在屏幕上');
});

test('renderTrace：没有 observations 时说清为什么空，而不是印一张空表', () => {
  const r = run('cfg-clean'); // 没传 observations
  const text = renderTrace(r);
  assert.match(text, /没有读者，或者没有一条不变量被读者完整覆盖/);
  assert.equal(/^ {2}[✓✗] /m.test(text), false);
});

// ───────────────────────────── renderOrder

test('renderOrder：有安全顺序时给当前顺序、安全顺序和前缀态个数', () => {
  const text = renderOrder(run('cfg-order'));
  assert.equal(
    text,
    [
      '当前顺序：minReplicas → maxReplicas → timeoutMs',
      '安全顺序：maxReplicas → minReplicas → timeoutMs',
      '',
      '按安全顺序写，全部 4 个前缀态都不违反任何不变量。',
    ].join('\n'),
  );
});

test('renderOrder：无安全顺序时列出环与每条边的理由', () => {
  const text = renderOrder(run('cfg-atomic-needed'));
  assert.match(text, /^不存在安全的写入顺序。必须原子交换的字段集合：$/m);
  assert.match(text, /^  \{timeoutMs、requestTimeoutMs\}$/m);
  assert.match(text, /^    requestTimeoutMs 必须先于 timeoutMs（I1）$/m);
  assert.match(text, /^    timeoutMs 必须先于 requestTimeoutMs（I1）$/m);
});

test('renderOrder：穷举路径要说「穷举了几个」，不能含糊成「没有」', () => {
  const r = analyzeConfig(
    build({
      invariants: [{ id: 'I1', expr: 'a + b == 4' }],
      reload: { mode: 'sequential', steps: ['a', 'b'] },
      from: { a: 1, b: 3 },
      to: { a: 3, b: 1 },
    }),
  );
  const text = renderOrder(r);
  assert.equal(text, ['已穷举全部 2 个排列，没有一个是安全的。', '只能靠原子交换，或者改读者。'].join('\n'));
});

test('renderOrder：顺序本来就安全时直说', () => {
  const text = renderOrder(run('cfg-clean'));
  assert.equal(
    text,
    ['当前顺序：maxReplicas → minReplicas → timeoutMs → retries', '这个顺序是安全的：全部前缀态都不违反任何不变量。'].join('\n'),
  );
});

test('renderOrder：证据不足时不得说出「安全」两个字', () => {
  // 「安全」是全称断言。只要有一条不变量算不出来，它就无从谈起。
  for (const name of ['cfg-undeclared', 'cfg-expr-error']) {
    const text = renderOrder(run(name));
    assert.match(text, /^证据不可信：1 条不变量算不出来/, `${name} 没有报出证据不足`);
    assert.equal(text.includes('这个顺序是安全的'), false, `${name} 在证据不足时仍然声称安全`);
    assert.match(text, /在能算出来的不变量里，这个顺序没有暴露违规前缀态。/);
  }
});

// ───────────────────────────── renderJson

test('renderJson：可解析，键集合固定', () => {
  const obj = JSON.parse(renderJson(run('cfg-stale')));
  assert.deepEqual(Object.keys(obj), ['tool', 'version', 'name', 'mode', 'order', 'varying', 'verdict', 'counts', 'findings']);
  assert.equal(obj.tool, 'reloadproof');
  assert.equal(obj.verdict, 'violated');
  assert.deepEqual(Object.keys(obj.counts), ['critical', 'error', 'warn', 'info', 'undecidable']);
});

test('renderJson：内部字段不外泄（lines / seq / severity 由 code 决定）', () => {
  const obj = JSON.parse(renderJson(run('cfg-stale')));
  for (const f of obj.findings) {
    assert.deepEqual(Object.keys(f), ['code', 'severity', 'headline', 'detail']);
    assert.equal('lines' in f, false, 'lines 是给人看的排版产物，不该进机器接口');
    assert.equal('seq' in f, false);
  }
});

test('renderJson：没有 detail 时是 null，不是 undefined（JSON 里会整个消失）', () => {
  const obj = JSON.parse(renderJson(run('cfg-clean')));
  assert.deepEqual(obj.findings, []);
  const withNull = JSON.parse(renderJson(run('cfg-vacuous')));
  assert.ok(withNull.findings.length > 0);
  for (const f of withNull.findings) assert.ok('detail' in f);
});
