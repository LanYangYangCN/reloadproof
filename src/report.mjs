/**
 * 渲染器。只排版，不生成文案 —— 文案在分析器里，因为同一份结论要被三种消费者读。
 *
 * 一条纪律：渲染器读的每个 detail 键名，都必须在分析器里真的写出来了。
 * 键名不匹配不会改变结论、不会改变退出码，只会让屏幕上少一行 —— 单元测试看不出来，
 * 必须靠渲染级断言锁住。
 */

import { TOOL, VERSION } from './version.mjs';
import { RULES, ruleOf } from './rules.mjs';
import { countsOf, verdictOf } from './verdict.mjs';

const MAX_TRACE_ROWS = 64;

export function renderCheck(result) {
  const counts = countsOf(result.findings);
  const verdict = verdictOf(result.findings);
  const lines = [];

  lines.push(`${TOOL} ${VERSION} · ${result.name} · ${result.mode}`);
  lines.push('');
  lines.push(`结论：${verdict}（critical ${counts.critical} / error ${counts.error} / warn ${counts.warn} / info ${counts.info} / undecidable ${counts.undecidable}）`);
  if (result.mode === 'atomic') {
    lines.push('刷新顺序：（原子交换，没有逐字段顺序）');
  } else if (result.order.length > 0) {
    const idle = (result.steps ?? []).filter((f) => !result.order.includes(f));
    lines.push(
      `刷新顺序：${result.order.join(' → ')}${idle.length > 0 ? `（声明的步骤里还有 ${idle.join('、')}，取值没变）` : ''}`,
    );
  } else {
    lines.push('刷新顺序：（没有会变的字段）');
  }
  if (result.changing.length > result.order.length) {
    const frozen = result.changing.filter((f) => !result.order.includes(f));
    lines.push(`不会被刷新但取值变了：${frozen.join('、')}`);
  }
  lines.push('');

  if (result.findings.length === 0) {
    lines.push('没有发现问题。');
    lines.push('');
    lines.push('这不是「什么都没检查」：全部可达中间态都被逐一验证过，一个都没违反不变量。');
    return lines.join('\n');
  }

  for (let i = 0; i < result.findings.length; i += 1) {
    const f = result.findings[i];
    lines.push(`[${i + 1}] ${f.code} ${f.severity}  ${f.headline}`);
    for (const l of f.lines) lines.push(`    ${l}`);
    lines.push('');
  }

  lines.push(`提示：\`${TOOL} explain <规则码>\` 看某条规则的完整说明。`);
  return lines.join('\n');
}

export function renderJson(result) {
  const counts = countsOf(result.findings);
  const verdict = verdictOf(result.findings);
  return JSON.stringify(
    {
      tool: TOOL,
      version: VERSION,
      name: result.name,
      mode: result.mode,
      order: result.order,
      varying: result.varying,
      verdict,
      counts,
      findings: result.findings.map((f) => ({
        code: f.code,
        severity: f.severity,
        headline: f.headline,
        detail: f.detail ?? null,
      })),
    },
    null,
    2,
  );
}

export function renderRules() {
  const lines = [];
  lines.push(`${TOOL} ${VERSION} · 共 ${RULES.length} 条规则`);
  lines.push('');
  const w = Math.max(...RULES.map((r) => r.code.length));
  const s = Math.max(...RULES.map((r) => r.severity.length));
  for (const r of [...RULES].sort((a, b) => a.causeOrder - b.causeOrder)) {
    lines.push(`${r.code.padEnd(w)}  ${r.severity.padEnd(s)}  ${r.title}`);
  }
  lines.push('');
  lines.push('排序按 causeOrder，不按编号：报告里第一条永远是最上游的那条。');
  return lines.join('\n');
}

export function renderExplain(code) {
  const r = ruleOf(code);
  if (!r) return null;
  const lines = [];
  lines.push(`${r.code} · ${r.severity} · ${r.title}`);
  lines.push('');
  lines.push('为什么算问题：');
  lines.push(`  ${r.why}`);
  lines.push('');
  lines.push('怎么修：');
  lines.push(`  ${r.fix}`);
  return lines.join('\n');
}

export function renderTrace(result) {
  const lines = [];
  lines.push(`${TOOL} ${VERSION} · ${result.name} · 读者视角`);
  lines.push('');
  if (!result.observations || result.observations.length === 0) {
    lines.push('没有读者，或者没有一条不变量被读者完整覆盖 —— 没什么可枚举的。');
    return lines.join('\n');
  }
  const label = {
    snapshot: '取快照',
    unordered: '逐字段读 · 无固定顺序',
    ordered: '逐字段读 · 有固定顺序',
    atomic: '原子交换',
  };
  for (const ob of result.observations) {
    const bad = ob.states.filter((s) => s.violations.length > 0).length;
    lines.push(`读者 ${ob.reader}（${ob.mode} / ${label[ob.basis] ?? ob.basis}）`);
    lines.push(`  能观测到的不变量：${ob.invariants.join('、')}`);
    lines.push(`  可观测状态 ${ob.states.length} 个，其中 ${bad} 个违反不变量`);
    lines.push('');
    const shown = ob.states.slice(0, MAX_TRACE_ROWS);
    for (const s of shown) {
      const mark = s.violations.length > 0 ? '✗' : '✓';
      const tail = s.violations.length > 0 ? `  违反 ${s.violations.join('、')}` : '';
      lines.push(`  ${mark} ${s.state}${tail}`);
    }
    if (ob.states.length > shown.length) {
      lines.push(`  … 还有 ${ob.states.length - shown.length} 个状态未显示`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderOrder(result) {
  const lines = [];
  const rl060 = result.findings.find((f) => f.code === 'RL060');
  const rl041 = result.findings.find((f) => f.code === 'RL041');

  // 「安全」是个全称断言：只要有一条不变量没算出来，这个断言就不成立。
  // 「不安全」是存在性断言，加进更多不变量只会让可选顺序更少，所以它照样成立。
  const undec = result.findings.filter((f) => f.severity === 'undecidable');
  const caveat = undec.length > 0;
  if (caveat) {
    lines.push(`证据不可信：${undec.length} 条不变量算不出来，下面的话只覆盖能算出来的那些。`);
    for (const f of undec) lines.push(`  ${f.code}  ${f.headline}`);
    lines.push('');
  }

  if (rl060) {
    lines.push(`当前顺序：${rl060.detail.current.join(' → ')}`);
    lines.push(`安全顺序：${rl060.detail.order.join(' → ')}`);
    lines.push('');
    lines.push(
      caveat
        ? `按安全顺序写，全部 ${rl060.detail.order.length + 1} 个前缀态都不违反能算出来的那些不变量。`
        : `按安全顺序写，全部 ${rl060.detail.order.length + 1} 个前缀态都不违反任何不变量。`,
    );
    return lines.join('\n');
  }
  if (rl041) {
    if (rl041.detail.exhaustive) {
      lines.push(`已穷举全部 ${rl041.detail.tried} 个排列，没有一个是安全的。`);
      lines.push('只能靠原子交换，或者改读者。');
      return lines.join('\n');
    }
    lines.push('不存在安全的写入顺序。必须原子交换的字段集合：');
    for (const g of rl041.detail.groups) {
      lines.push(`  {${g.fields.join('、')}}`);
      for (const e of g.edges) {
        lines.push(`    ${e.before} 必须先于 ${e.after}（${e.invariant}）`);
      }
    }
    return lines.join('\n');
  }
  lines.push(`当前顺序：${result.order.join(' → ') || '（原子交换）'}`);
  lines.push(
    caveat
      ? '在能算出来的不变量里，这个顺序没有暴露违规前缀态。'
      : '这个顺序是安全的：全部前缀态都不违反任何不变量。',
  );
  return lines.join('\n');
}
