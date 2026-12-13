/**
 * 结论与退出码。纯叶子模块。
 *
 * 四态：
 *   proven       没有 critical/error/warn，也没有 undecidable  → 0
 *   violated     有 critical/error/warn                      → 1
 *   inconclusive 有 undecidable（即使同时有 critical）        → 3
 *   usage        用法错误                                    → 2
 *
 * 证据层优先：算不出来的东西不能报成「没问题」，也不能报成「有问题」。
 * 退出码 3 与 1 必须分开 —— 混成一个红，开发者会去修一个根本不存在的问题。
 */

import { VERDICTS, EXIT_CODES } from './rules.mjs';

const FAILING = new Set(['critical', 'error', 'warn']);

export function verdictOf(findings) {
  const counts = countsOf(findings);
  if (counts.undecidable > 0) return VERDICTS.INCONCLUSIVE;
  if (counts.critical + counts.error + counts.warn > 0) return VERDICTS.VIOLATED;
  return VERDICTS.PROVEN;
}

export function countsOf(findings) {
  const counts = { critical: 0, error: 0, warn: 0, info: 0, undecidable: 0 };
  for (const f of findings) {
    if (counts[f.severity] === undefined) {
      throw new RangeError(`未知严重度：${f.severity}`);
    }
    counts[f.severity] += 1;
  }
  return counts;
}

export function exitOf(verdict) {
  const code = EXIT_CODES[verdict];
  if (code === undefined) throw new RangeError(`未知结论：${verdict}`);
  return code;
}

export function isFailing(severity) {
  return FAILING.has(severity);
}
