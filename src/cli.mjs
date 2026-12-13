/**
 * CLI。三条纪律：
 *
 *   1. 不用 process.exit() —— 管道场景下 Node 可能丢掉尚未 flush 的 stdout。
 *      统一 process.exitCode = N + 自然退出。唯一例外是 EPIPE：写不出去了，立刻走。
 *   2. 退出码必须能在屏幕上找到对应的那一行。找不到就是设计错了。
 *   3. 描述型命令（rules / explain）不继承推断型命令的退出码。
 *      它们只回答问题，不对你的配置下判断，恒为 0。
 */

import { readFileSync } from 'node:fs';
import { TOOL, VERSION } from './version.mjs';
import { normalizeConfig, ConfigError } from './config.mjs';
import { analyzeConfig, AnalyzeError } from './analyze.mjs';
import { verdictOf, exitOf } from './verdict.mjs';
import { renderCheck, renderJson, renderRules, renderExplain, renderTrace, renderOrder } from './report.mjs';
import { EXIT } from './rules.mjs';

export const USAGE = `${TOOL} ${VERSION} —— 证明配置热更新会不会暴露违规的中间态

用法：
  ${TOOL} check <config.json> [--json]   分析一份刷新计划
  ${TOOL} trace <config.json>            逐读者列出它能观测到的全部状态
  ${TOOL} order <config.json>            只回答「有没有安全顺序」
  ${TOOL} rules                          列出全部规则
  ${TOOL} explain <规则码>               解释一条规则
  ${TOOL} --version | --help

<config.json> 写 - 表示从标准输入读。

退出码：
  0  通过：全部可达中间态都验证过，没有一条不变量被违反
  1  发现问题：存在可达的违规状态，或者刷新计划本身自相矛盾
  2  用法错误：参数、文件、配置格式不对（含 JSON 解析失败）
  3  证据不可信：有不变量算不出来（未声明字段 / 语法错 / 规模超限）`;

const SPEC = {
  check: { positional: 1, flags: new Set(['--json']) },
  trace: { positional: 1, flags: new Set() },
  order: { positional: 1, flags: new Set() },
  rules: { positional: 0, flags: new Set() },
  explain: { positional: 1, flags: new Set() },
};

class UsageError extends Error {}

function parseArgs(argv, spec) {
  const positional = [];
  const flags = new Set();
  for (const a of argv) {
    if (a.startsWith('--')) {
      if (!spec.flags.has(a)) throw new UsageError(`不认识的选项 ${a}`);
      flags.add(a);
      continue;
    }
    positional.push(a);
  }
  if (positional.length !== spec.positional) {
    throw new UsageError(
      `需要 ${spec.positional} 个位置参数，实际给了 ${positional.length} 个${positional.length > 0 ? `（${positional.join(' ')}）` : ''}`,
    );
  }
  return { positional, flags };
}

function loadConfig(path) {
  let text;
  try {
    text = path === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
  } catch (e) {
    throw new UsageError(`读不到配置文件 ${path}：${e.code === 'ENOENT' ? '文件不存在' : e.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new UsageError(`配置文件不是合法 JSON：${e.message}`);
  }
  try {
    return normalizeConfig(raw);
  } catch (e) {
    if (e instanceof ConfigError) throw new UsageError(`配置不合法：${e.message}`);
    throw e;
  }
}

export function run(argv) {
  if (argv.length === 0) return { out: USAGE, err: '', code: EXIT.USAGE };

  const head = argv[0];
  if (head === '--version' || head === '-v') return { out: `${TOOL} ${VERSION}`, err: '', code: 0 };
  if (head === '--help' || head === '-h') return { out: USAGE, err: '', code: 0 };

  const spec = SPEC[head];
  if (!spec) {
    return { out: USAGE, err: `未知子命令：${head}`, code: EXIT.USAGE };
  }

  let parsed;
  try {
    parsed = parseArgs(argv.slice(1), spec);
  } catch (e) {
    if (e instanceof UsageError) return { out: USAGE, err: e.message, code: EXIT.USAGE };
    throw e;
  }

  if (head === 'rules') return { out: renderRules(), err: '', code: 0 };

  if (head === 'explain') {
    const text = renderExplain(parsed.positional[0]);
    if (text === null) {
      return { out: renderRules(), err: `没有这条规则：${parsed.positional[0]}`, code: EXIT.USAGE };
    }
    return { out: text, err: '', code: 0 };
  }

  let config;
  try {
    config = loadConfig(parsed.positional[0]);
  } catch (e) {
    if (e instanceof UsageError) return { out: '', err: e.message, code: EXIT.USAGE };
    throw e;
  }

  let result;
  try {
    result = analyzeConfig(config, { observations: head === 'trace' });
  } catch (e) {
    if (e instanceof AnalyzeError) {
      return { out: `证据不可信：${e.message}`, err: '', code: EXIT.INCONCLUSIVE };
    }
    throw e;
  }

  if (head === 'trace') return { out: renderTrace(result), err: '', code: exitOf(verdictOf(result.findings)) };
  if (head === 'order') {
    // 证据层优先：只要有一条不变量算不出来，「有没有安全顺序」就答不了。
    // RL044 本身就是 undecidable，所以这里不必单独判它。
    const has = (c) => result.findings.some((f) => f.code === c);
    const code =
      verdictOf(result.findings) === 'inconclusive' ? EXIT.INCONCLUSIVE : has('RL041') ? EXIT.VIOLATED : EXIT.PROVEN;
    return { out: renderOrder(result), err: '', code };
  }

  if (parsed.flags.has('--json')) {
    return { out: renderJson(result), err: '', code: exitOf(verdictOf(result.findings)) };
  }
  return { out: renderCheck(result), err: '', code: exitOf(verdictOf(result.findings)) };
}

export function main() {
  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
    throw err;
  });
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
