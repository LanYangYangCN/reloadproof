#!/usr/bin/env node
/**
 * 规则/数字/入口对账。九项，每项只回答一个是非题，任一不过就退 1。
 *
 * 这里的每一次「数」，都要问权威来源：
 *   用例数问测试运行器（`# tests N`），导出数问模块本身，规则数问 RULES。
 *   正则只能当兜底，而且它数不到 for 循环里生成的用例。
 *
 * 两条容易犯的口径错（都真犯过）：
 *   ① 扫 README 全文找 `RL\d{3}` —— 正文里提到「已删掉 RP031」会被当成表里有它。
 *      所以规则表只扫**表格行**（以 `| ` 开头且第二格是规则码）。
 *   ② 假设「结论」与「退出码」是双射。实际 3 个结论对 4 个码（用法错误没有结论）。
 *      所以这里做两方向检查，而不是比对两个集合相等。
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { RULES, EXIT, EXIT_CODES, VERDICTS } from '../src/rules.mjs';
import * as api from '../src/index.mjs';
import { USAGE } from '../src/cli.mjs';
import { normalizeConfig } from '../src/config.mjs';
import { analyzeConfig } from '../src/analyze.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const listDir = (d, re) => readdirSync(join(ROOT, d)).filter((f) => re.test(f)).sort();

const problems = [];
const fail = (gate, msg) => problems.push(`[${gate}] ${msg}`);
let checks = 0;

function gate(name, fn) {
  checks += 1;
  const before = problems.length;
  try {
    fn();
  } catch (e) {
    problems.push(`[${name}] 抛错：${e.message}`);
  }
  return problems.length === before;
}

const README = read('README.md');
const PKG = JSON.parse(read('package.json'));

// ── 1. 规则表：只扫表格行
gate('rules-table', () => {
  const rows = README.split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\| *RL\d{3} *\|/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()));
  if (rows.length !== RULES.length) {
    fail('rules-table', `README 规则表有 ${rows.length} 行，RULES 有 ${RULES.length} 条`);
  }
  const seen = new Map();
  for (const cells of rows) {
    const [, code, severity] = cells;
    if (!/^RL\d{3}$/.test(code)) fail('rules-table', `规则码格式不对：${code}`);
    if (seen.has(code)) fail('rules-table', `规则码重复：${code}`);
    seen.set(code, severity);
  }
  for (const r of RULES) {
    if (!seen.has(r.code)) {
      fail('rules-table', `README 规则表缺 ${r.code}（${r.title}）`);
      continue;
    }
    if (seen.get(r.code) !== r.severity) {
      fail('rules-table', `${r.code} 严重度不符：README 写 ${seen.get(r.code)}，代码是 ${r.severity}`);
    }
  }
  for (const code of seen.keys()) {
    if (!RULES.some((r) => r.code === code)) fail('rules-table', `README 里有 ${code}，代码里没有`);
  }
});

// ── 2. 每条规则在 src/ 至少有一个发射点（永不触发的规则比没有规则更糟）
gate('rules-emitted', () => {
  const src = listDir('src', /\.mjs$/).map((f) => read('src', f)).join('\n');
  for (const r of RULES) {
    const hits = src.split(`push('${r.code}'`).length - 1;
    if (hits === 0) fail('rules-emitted', `${r.code} 在 src/ 里没有任何发射点 —— 它永远不会出现在报告里`);
  }
});

// ── 3. 每条规则至少被测试或夹具覆盖一次
gate('rules-tested', () => {
  const tests = listDir('test', /\.mjs$/).map((f) => read('test', f)).join('\n');
  const fixtures = listDir('examples/fixtures', /\.json$/).map((f) => read('examples/fixtures', f)).join('\n');
  const hay = `${tests}\n${fixtures}`;
  for (const r of RULES) {
    if (!hay.includes(r.code)) fail('rules-tested', `${r.code} 没有任何测试或夹具覆盖`);
  }
});

// ── 4. 数字：README 数量表 ↔ 实测
gate('numbers', () => {
  const testRun = spawnSync(process.execPath, ['--test'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const m = (testRun.stdout + testRun.stderr).match(/^# tests (\d+)$/m);
  if (!m) {
    fail('numbers', '拿不到测试用例数（`# tests N` 没出现）—— 数不出来就不能写进 README');
    return;
  }
  const actual = {
    模块: listDir('src', /\.mjs$/).length,
    规则: RULES.length,
    导出: Object.keys(api).length,
    用例: Number(m[1]),
    夹具: listDir('examples/fixtures', /\.json$/).length,
    测试文件: listDir('test', /\.mjs$/).length,
  };
  const unit = { 模块: '个', 规则: '条', 导出: '个', 用例: '条', 夹具: '个', 测试文件: '个' };
  const found = new Set();
  for (const line of README.split('\n')) {
    const row = line.match(/^\|\s*(\S+)\s*\|\s*(\d+)\s*(个|条)\s*\|/);
    if (!row) continue;
    const [, key, num] = row;
    if (!(key in actual)) continue;
    found.add(key);
    if (Number(num) !== actual[key]) fail('numbers', `README 写「${key} ${num} ${unit[key]}」，实际 ${actual[key]}`);
  }
  for (const key of Object.keys(actual)) {
    if (!found.has(key)) fail('numbers', `README 数量表里没有「${key}」这一行 —— 数字不写出来就没法对账`);
  }
});

// ── 5. 退出码：EXIT_CODES ↔ USAGE 双向
gate('exit-codes', () => {
  const usageCodes = new Map();
  for (const line of USAGE.split('\n')) {
    const m = line.match(/^\s+(\d)\s+(\S+?)[：:]/);
    if (m) usageCodes.set(Number(m[1]), m[2]);
  }
  const declared = new Map(Object.entries(EXIT_CODES).map(([k, v]) => [v, k]));
  // 方向一：每个结论的退出码，都要在 USAGE 里有一行
  for (const [verdict, code] of Object.entries(EXIT_CODES)) {
    if (!usageCodes.has(code)) fail('exit-codes', `结论 ${verdict} 的退出码 ${code} 在 USAGE 里找不到对应行`);
  }
  // 方向二：USAGE 里的每个码，都要么对应一个结论，要么被明确标成「用法错误」
  for (const [code, label] of usageCodes) {
    if (declared.has(code)) continue;
    if (!/用法错误|usage/i.test(label)) {
      fail('exit-codes', `USAGE 里的退出码 ${code}（${label}）既不对应任何结论，也没标成用法错误`);
    }
  }
  // 退出码必须是 0..3 且互不相同 —— 混成一个红，开发者会去修不存在的问题
  const codes = Object.values(EXIT).sort();
  if (JSON.stringify(codes) !== JSON.stringify([0, 1, 2, 3])) {
    fail('exit-codes', `EXIT 应该是 {0,1,2,3}，实际 ${JSON.stringify(codes)}`);
  }
  const used = Object.values(EXIT_CODES);
  if (new Set(used).size !== used.length) fail('exit-codes', `EXIT_CODES 里有重复的退出码：${used.join(',')}`);
  for (const v of Object.values(VERDICTS)) {
    if (!(v in EXIT_CODES)) fail('exit-codes', `结论 ${v} 没有退出码`);
  }
});

// ── 6. 子命令：SPEC ↔ USAGE 双向
gate('usage-branches', () => {
  const src = read('src', 'cli.mjs');
  const specBlock = src.slice(src.indexOf('const SPEC'), src.indexOf('};', src.indexOf('const SPEC')));
  const specKeys = [...specBlock.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  if (specKeys.length === 0) fail('usage-branches', 'SPEC 里一个子命令都没解析到 —— 这道门在空转');
  for (const k of specKeys) {
    if (!USAGE.includes(`  ${api.TOOL} ${k}`)) fail('usage-branches', `子命令 ${k} 在 USAGE 里没有对应行`);
  }
  const usageKeys = [...USAGE.matchAll(/^\s{2}reloadproof (\w+)/gm)].map((m) => m[1]);
  for (const k of usageKeys) {
    if (!specKeys.includes(k)) fail('usage-branches', `USAGE 里写了子命令 ${k}，但 SPEC 里没有 —— 敲下去会报「未知子命令」`);
  }
});

// ── 7. npm scripts ↔ README（每个脚本都要在文档里露过面）
gate('npm-scripts', () => {
  const names = Object.keys(PKG.scripts ?? {});
  if (names.length === 0) fail('npm-scripts', 'package.json 里没有 scripts');
  for (const n of names) {
    const needle = n === 'test' ? 'npm test' : `npm run ${n}`;
    if (!README.includes(needle)) fail('npm-scripts', `脚本 ${n} 没在 README 里出现过（应写成 \`${needle}\`）`);
  }
});

// ── 8. 夹具：每个都能跑通，且文件数 == README 声明的数
gate('fixtures-valid', () => {
  const files = listDir('examples/fixtures', /\.json$/);
  for (const f of files) {
    let cfg;
    try {
      cfg = normalizeConfig(JSON.parse(read('examples/fixtures', f)));
    } catch (e) {
      fail('fixtures-valid', `${f} 归一化失败：${e.message}`);
      continue;
    }
    try {
      analyzeConfig(cfg);
    } catch (e) {
      fail('fixtures-valid', `${f} 分析失败：${e.message}`);
    }
  }
});

// ── 9. bin 入口：文件存在、有 shebang、指向 main，且 package.json 的 bin 指对
gate('bin-entry', () => {
  const bin = PKG.bin?.reloadproof;
  if (!bin) {
    fail('bin-entry', 'package.json 里没有 bin.reloadproof');
    return;
  }
  const p = join(ROOT, bin);
  if (!existsSync(p) || !statSync(p).isFile()) {
    fail('bin-entry', `bin 指向的 ${bin} 不存在`);
    return;
  }
  const text = readFileSync(p, 'utf8');
  if (!text.startsWith('#!/usr/bin/env node')) fail('bin-entry', `${bin} 缺 shebang`);
  if (!text.includes('main()')) fail('bin-entry', `${bin} 没有调用 main()`);
  if (!text.includes('cli.mjs')) fail('bin-entry', `${bin} 没有从 cli.mjs 导入`);
});

// ─────────────────────────────────────────────────────────────────────────────
if (problems.length > 0) {
  console.error(`对账失败：${problems.length} 个问题（共 ${checks} 项检查）`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`对账通过：${checks} 项全部一致（规则 ${RULES.length} 条 / 导出 ${Object.keys(api).length} 个）。`);
