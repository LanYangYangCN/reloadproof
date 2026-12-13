#!/usr/bin/env node
/**
 * 变异测试。
 *
 * 三条纪律：
 *   1. **先断言基线全绿**。基线本身有红点时，每个变异都会被算成「抓住了」——
 *      那不是变异被抓住，那是原本就坏着。
 *   2. 存活（全绿）说明测试的形状没覆盖公式的形状。**补断言，不要删变异。**
 *   3. 红了还要看**红在哪一行**。红了但不是预期的那条用例，说明分不清
 *      「抓住了我造的变异」和「因为别的原因红了」。
 *
 * 用法：
 *   node scripts/mutate.mjs            跑全部
 *   node scripts/mutate.mjs --list     只列出变异
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const LIST_ONLY = process.argv.includes('--list');

const MUTATIONS = [
  {
    id: 'M01',
    file: 'src/states.mjs',
    what: '可达性推导丢掉下界推进（g 永远停在 0）',
    from: '      if (g < lower) g = lower;\n',
    to: '      // mutation: 丢掉下界推进\n',
    expect: /reachableMasks/,
  },
  {
    id: 'M02',
    file: 'src/states.mjs',
    what: '前缀态少生成一个（n 个而不是 n+1 个）',
    from: 'for (let k = 0; k <= order.length; k += 1) out.push',
    to: 'for (let k = 0; k < order.length; k += 1) out.push',
    expect: /prefixMasks/,
  },
  {
    id: 'M03',
    file: 'src/order.mjs',
    what: '约束边的方向判据取反',
    from: "    if (!newOldOk) push(edge(rf, lf, cmp.invId, 'new-old'));",
    to: "    if (newOldOk) push(edge(rf, lf, cmp.invId, 'new-old'));",
    expect: /deriveConstraints/,
  },
  {
    id: 'M04',
    file: 'src/analyze.mjs',
    what: '把回滚的区间态当成后缀态（只扫 k=n）',
    from: '      for (let k = j; k <= n; k += 1) {',
    to: '      for (let k = n; k <= n; k += 1) {',
    expect: /cfg-rollback/,
  },
  {
    id: 'M05',
    file: 'src/analyze.mjs',
    what: '最终态不安全时仍然做顺序分析',
    from: 'if (!isAtomic && n > 0 && endpointsInvs.length > 0 && finalSafe) {',
    to: 'if (!isAtomic && n > 0 && endpointsInvs.length > 0) {',
    expect: /bootOnly/,
  },
  {
    id: 'M06',
    file: 'src/analyze.mjs',
    what: '规模超限不弃权（静默继续）',
    from: '  if (n > MASK_LIMIT) {',
    to: '  if (false && n > MASK_LIMIT) {',
    expect: /16 个|AnalyzeError/,
  },
  {
    id: 'M07',
    file: 'src/analyze.mjs',
    what: '无序读者零违规时也报 RL030',
    from: "    if (basis === 'unordered' && extraCount > 0) {",
    to: "    if (basis === 'unordered' && extraCount >= 0) {",
    expect: /不报 RL030|不误报/,
  },
  {
    id: 'M08',
    file: 'src/verdict.mjs',
    what: '证据层不再优先（undecidable 被当成普通红点）',
    from: '  if (counts.undecidable > 0) return VERDICTS.INCONCLUSIVE;',
    to: '  if (false) return VERDICTS.INCONCLUSIVE;',
    expect: /证据层优先|undecidable/,
  },
  {
    id: 'M09',
    file: 'src/report.mjs',
    what: 'order 子命令在证据不足时照样声称安全',
    from: '  const caveat = undec.length > 0;',
    to: '  const caveat = false;',
    expect: /证据不足/,
  },
  {
    id: 'M10',
    file: 'src/config.mjs',
    what: '白名单多认一个拼写错误（bootonly）',
    from: "const FIELD_KEYS = new Set(['bootOnly']);",
    to: "const FIELD_KEYS = new Set(['bootOnly', 'bootonly']);",
    expect: /白名单|bootonly/,
  },
  {
    id: 'M11',
    file: 'src/expr.mjs',
    what: '比较改成左结合（a < b < c 不再报错）',
    from: `  function parseCmp() {
    const left = parseAdd();
    const t = peek();
    if (t.k === 'op' && REL.has(t.v)) {
      p += 1;
      const right = parseAdd();
      return { t: 'bin', op: t.v, l: left, r: right };
    }
    return left;
  }`,
    to: `  function parseCmp() {
    let left = parseAdd();
    while (peek().k === 'op' && REL.has(peek().v)) {
      const op = peek().v;
      p += 1;
      left = { t: 'bin', op, l: left, r: parseAdd() };
    }
    return left;
  }`,
    expect: /非结合|比较/,
  },
  {
    id: 'M12',
    file: 'src/cli.mjs',
    what: 'CLI 吞掉退出码（永远 0）',
    from: '  process.exitCode = r.code;',
    to: '  process.exitCode = 0;',
    expect: /退出码/,
  },
];

if (LIST_ONLY) {
  for (const m of MUTATIONS) console.log(`${m.id}  ${m.file}  ${m.what}`);
  console.log(`\n共 ${MUTATIONS.length} 个变异。`);
  process.exit(0);
}

const hash = (s) => createHash('sha256').update(s).digest('hex');

function runTests() {
  const r = spawnSync(process.execPath, ['--test'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const text = `${r.stdout}\n${r.stderr}`;
  const failLine = text.match(/^# fail (\d+)$/m);
  const passLine = text.match(/^# pass (\d+)$/m);
  const names = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  return {
    code: r.status,
    fail: failLine ? Number(failLine[1]) : null,
    pass: passLine ? Number(passLine[1]) : null,
    names,
    text,
  };
}

// ── 基线：必须先全绿
console.log('基线检查…');
const base = runTests();
if (base.fail === null) {
  console.error('拿不到 `# fail N` —— 测试根本没跑起来，不能拿它当基线。');
  process.exit(1);
}
if (base.fail !== 0) {
  console.error(`基线就有 ${base.fail} 个红点。先修好再来做变异 —— 否则每个变异都会被算成「抓住了」。`);
  for (const n of base.names.slice(0, 5)) console.error(`  ✗ ${n}`);
  process.exit(1);
}
console.log(`基线全绿：${base.pass} 条通过，0 条失败。\n`);

// ── 逐个变异
let caught = 0;
const survived = [];
const misplaced = [];

for (const m of MUTATIONS) {
  const path = join(ROOT, m.file);
  const original = readFileSync(path, 'utf8');
  const before = hash(original);
  const hits = original.split(m.from).length - 1;
  if (hits !== 1) {
    console.error(`${m.id} 跳过：${m.file} 里匹配到 ${hits} 次（应为 1）。源码改过了，变异点要跟着改。`);
    survived.push(m.id);
    continue;
  }
  try {
    writeFileSync(path, original.replace(m.from, m.to));
    const r = runTests();
    if (r.fail === 0) {
      console.log(`✗ ${m.id} 存活 —— ${m.what}`);
      console.log(`    ${m.file}：全部 ${r.pass} 条仍然通过。测试的形状没覆盖这段代码。`);
      survived.push(m.id);
    } else if (!r.names.some((n) => m.expect.test(n))) {
      console.log(`? ${m.id} 红了，但红在别处 —— ${m.what}`);
      console.log(`    期望的用例名匹配 ${m.expect}，实际红的是：${r.names.slice(0, 3).join(' / ') || '(没有具名用例)'}`);
      misplaced.push(m.id);
    } else {
      const name = r.names.find((n) => m.expect.test(n));
      console.log(`✓ ${m.id} 抓住 —— ${m.what}`);
      console.log(`    ${name}`);
      caught += 1;
    }
  } finally {
    writeFileSync(path, original);
    if (hash(readFileSync(path, 'utf8')) !== before) {
      console.error(`!! ${m.file} 没有恢复原样，立刻停下。`);
      process.exit(1);
    }
  }
}

// ── 恢复后必须回到全绿
const after = runTests();
if (after.fail !== 0) {
  console.error(`\n变异全部回滚后仍然有 ${after.fail} 个红点 —— 说明某个变异没恢复干净。`);
  process.exit(1);
}

console.log('');
if (survived.length > 0 || misplaced.length > 0) {
  console.error(`${MUTATIONS.length} 个变异：抓住 ${caught}，存活 ${survived.length}，红在别处 ${misplaced.length}。`);
  if (survived.length > 0) console.error(`  存活：${survived.join(', ')}`);
  if (misplaced.length > 0) console.error(`  红在别处：${misplaced.join(', ')}`);
  process.exit(1);
}
console.log(`${MUTATIONS.length} 个变异全部被抓住，且每个都红在预期的用例上。`);
