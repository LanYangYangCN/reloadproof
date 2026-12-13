/**
 * 分析器：把一份配置 + 一个刷新计划 + 一组读者，变成一份按因果序排好的结论清单。
 *
 * 文案在这里生成（headline / lines），渲染器只排版。理由：同一份结论要被三种渲染器消费
 * （文本、JSON、explain），把文案放在渲染器里迟早会出现三份不一致的说法。
 *
 * 分析顺序就是 causeOrder 的顺序 —— 报告里第一条永远是最上游的那条。
 */

import { parse, evalExpr, collectFields, conjuncts, isBinaryFieldCompare } from './expr.mjs';
import { RULES, ruleOf } from './rules.mjs';
import {
  changingFields,
  varyingFields,
  stateFor,
  formatState,
  prefixMasks,
  allMasks,
  reachableMasks,
  maskKey,
} from './states.mjs';
import {
  deriveConstraints,
  topoSort,
  sccs,
  edgesWithin,
  searchSafeOrder,
} from './order.mjs';

export class AnalyzeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AnalyzeError';
  }
}

/** 穷举排列的字段数上限（7! = 5040）。超过就弃权，不猜。 */
export const ENUM_LIMIT = 7;

/** 逐字段读者枚举 2^n 时，参与枚举的字段数上限。 */
export const MASK_LIMIT = 16;

const CAUSE = new Map(RULES.map((r) => [r.code, r.causeOrder]));

function evalAll(invs, values) {
  const violations = [];
  for (const inv of invs) {
    let ok;
    try {
      ok = evalExpr(inv.ast, values);
    } catch (e) {
      violations.push({ invId: inv.id, expr: inv.expr, error: e.message });
      continue;
    }
    if (ok !== true) violations.push({ invId: inv.id, expr: inv.expr, error: null });
  }
  return violations;
}

/** 把不变量拆成二元比较（合取项）。拆不动的返回 null。 */
function comparisonsOf(inv) {
  const parts = conjuncts(inv.ast);
  const out = [];
  for (const p of parts) {
    if (!isBinaryFieldCompare(p)) return null;
    out.push({
      invId: inv.id,
      left: p.l.t === 'field' ? { field: p.l.name } : { const: p.l.v },
      op: p.op,
      right: p.r.t === 'field' ? { field: p.r.name } : { const: p.r.v },
      ast: p,
    });
  }
  return out;
}

export function analyzeConfig(config, opts = {}) {
  const findings = [];
  let seq = 0;
  const push = (code, payload) => {
    const rule = ruleOf(code);
    if (!rule) throw new AnalyzeError(`未知规则码 ${code}`);
    findings.push({ code, severity: rule.severity, seq: seq++, ...payload });
  };

  // ───────────────────────────── 1. 不变量本身
  const parsed = config.invariants.map((inv) => {
    try {
      const ast = parse(inv.expr);
      return { ...inv, ast, fields: collectFields(ast), parseError: null };
    } catch (e) {
      return { ...inv, ast: null, fields: [], parseError: e.message };
    }
  });

  const healthy = [];
  for (const inv of parsed) {
    if (inv.parseError) {
      push('RL013', {
        headline: `不变量 ${inv.id} 解析失败：${inv.parseError}`,
        lines: [`表达式：${inv.expr}`],
        detail: { invariant: inv.id, expr: inv.expr, reason: inv.parseError },
      });
      continue;
    }
    const undeclared = inv.fields.filter((f) => !config.fieldSet.has(f));
    if (undeclared.length > 0) {
      push('RL012', {
        headline: `不变量 ${inv.id} 引用了未声明的字段：${undeclared.join('、')}`,
        lines: [`表达式：${inv.expr}`, '这条不变量在任何一个状态下都算不出来 —— 结论是「没算」，不是「成立」。'],
        detail: { invariant: inv.id, expr: inv.expr, undeclared },
      });
      continue;
    }
    if (inv.fields.length === 0) {
      push('RL014', {
        headline: `不变量 ${inv.id} 没有引用任何字段，它不会因为配置变化而失败`,
        lines: [`表达式：${inv.expr}`, '一条永远成立的约束等于没有约束 —— 你会以为这里被检查过了。'],
        detail: { invariant: inv.id, expr: inv.expr },
      });
      continue;
    }
    healthy.push(inv);
  }

  // ───────────────────────────── 2. 两个端点
  const endpointsOk = [];
  for (const inv of healthy) {
    let oldOk = null;
    let newOk = null;
    let evalError = null;
    try {
      oldOk = evalExpr(inv.ast, config.from);
      newOk = evalExpr(inv.ast, config.to);
    } catch (e) {
      evalError = e.message;
    }
    if (evalError) {
      push('RL013', {
        headline: `不变量 ${inv.id} 在端点状态上求值失败：${evalError}`,
        lines: [`表达式：${inv.expr}`],
        detail: { invariant: inv.id, expr: inv.expr, reason: evalError },
      });
      continue;
    }
    let bad = false;
    if (oldOk !== true) {
      bad = true;
      push('RL010', {
        headline: `旧配置本身就违反不变量 ${inv.id}`,
        lines: [
          `表达式：${inv.expr}`,
          `旧配置：${formatState(config, new Set())}`,
          '起点就是坏的 —— 先修配置发布流程，再回来分析刷新过程。',
        ],
        detail: { invariant: inv.id, expr: inv.expr, state: config.from },
      });
    }
    if (newOk !== true) {
      bad = true;
      push('RL011', {
        headline: `新配置本身就违反不变量 ${inv.id}`,
        lines: [
          `表达式：${inv.expr}`,
          `新配置：${formatState(config, new Set(config.fieldNames))}`,
          '哪怕交换是原子的、所有读者都取快照，落地之后系统照样是坏的。',
        ],
        detail: { invariant: inv.id, expr: inv.expr, state: config.to },
      });
    }
    if (!bad) endpointsOk.push(inv);
  }

  // ───────────────────────────── 3. 刷新计划的结构
  const steps = config.reload.steps;
  const isAtomic = config.reload.mode === 'atomic';

  if (isAtomic && steps !== null) {
    push('RL020', {
      headline: '声明为原子交换，却又给了逐字段写入步骤',
      lines: [
        `steps：${steps.join(' → ')}`,
        '两者只能成立一个：要么真做原子交换（删掉 steps），要么承认是逐字段写（把 mode 改成 sequential）。',
      ],
      detail: { steps },
    });
  }

  if (isAtomic && (config.reload.onFailure === 'rollback' || config.reload.rollbackOrder === 'forward')) {
    push('RL023', {
      headline: '原子交换模式下失败处理设置不会被用到',
      lines: [
        `onFailure=${config.reload.onFailure}，rollbackOrder=${config.reload.rollbackOrder}`,
        '原子交换没有「写了一半」这个状态，所以这两项永远走不到。留着它们会让读者以为存在一条回滚路径。',
      ],
      detail: { onFailure: config.reload.onFailure, rollbackOrder: config.reload.rollbackOrder },
    });
  }

  const changing = changingFields(config);
  const bootOnly = new Set(config.fields.filter((f) => f.bootOnly).map((f) => f.name));
  const stepSet = new Set(steps ?? []);

  if (!isAtomic) {
    const stale = changing.filter((f) => !stepSet.has(f) && !bootOnly.has(f));
    if (stale.length > 0) {
      push('RL021', {
        headline: `${stale.length} 个会变的字段不在刷新路径上：${stale.join('、')}`,
        lines: [
          `刷新步骤只覆盖：${(steps ?? []).join(' → ')}`,
          '这些字段会永远停在启动时的值 —— 没有报错、没有告警、日志里一切正常，只有行为和配置对不上。',
          '如果它们确实只该在启动时读，就在 fields 里标 bootOnly: true，把意图写出来。',
        ],
        detail: { fields: stale },
      });
    }
  }

  for (const f of bootOnly) {
    if (stepSet.has(f)) {
      push('RL024', {
        headline: `字段 ${f} 声明为仅启动时读取，却出现在写入步骤里`,
        lines: ['声明与实现矛盾：要么 bootOnly 写错了，要么它不该在 steps 里。'],
        detail: { field: f },
      });
    } else if (config.from[f] !== config.to[f]) {
      push('RL025', {
        headline: `字段 ${f} 标记为仅启动时读取，新配置改了它，但这次刷新不会生效`,
        lines: [
          `旧值 ${config.from[f]} → 新值 ${config.to[f]}`,
          '改完配置、看到刷新成功、以为生效了 —— 实际要重启。这类「改了没生效」比报错更难查。',
        ],
        detail: { field: f, from: config.from[f], to: config.to[f] },
      });
    }
  }

  // ───────────────────────────── 4. 状态空间
  const varying = varyingFields(config);
  const writeOrder = isAtomic ? varying : (steps ?? []).filter((f) => varying.includes(f));
  const n = writeOrder.length;

  if (n > MASK_LIMIT) {
    throw new AnalyzeError(
      `同时刷新的字段有 ${n} 个，超过 ${MASK_LIMIT} 个就无法穷举状态空间。请拆分配置，或减少单次刷新的字段数。`,
    );
  }

  const endpointsInvs = endpointsOk;

  // 最终态是不是安全的？
  //
  // 这一位决定了「顺序分析」有没有意义。如果刷新结束后的状态本身就违反不变量
  // （典型原因：某个字段根本不在刷新路径上，最终态其实是 to 与 from 的混合），
  // 那么「换个写入顺序」这件事就无从谈起 —— 该修的是刷新路径，不是顺序。
  // 所以顺序分析只在最终态安全时才做，否则只报 RL040 把最终态指出来。
  const finalViolations = isAtomic ? [] : evalAll(endpointsInvs, stateFor(config, new Set(writeOrder)));
  const finalSafe = finalViolations.length === 0;

  // 前缀态违规（k 从 1 开始：k=0 就是旧配置，已经由 RL010 报过）
  const prefixViolations = [];
  if (!isAtomic) {
    for (let k = 1; k <= n; k += 1) {
      const mask = new Set(writeOrder.slice(0, k));
      const v = evalAll(endpointsInvs, stateFor(config, mask));
      if (v.length > 0) prefixViolations.push({ k, mask, violations: v });
    }
    if (prefixViolations.length > 0) {
      const first = prefixViolations[0];
      const isFinal = first.k === n;
      push('RL040', {
        headline: isFinal
          ? `刷新结束后的状态就违反不变量：${formatState(config, first.mask)}`
          : `写到第 ${first.k} 步时会暴露违规状态：${formatState(config, first.mask)}`,
        lines: [
          `违反：${first.violations.map((v) => v.invId).join('、')}`,
          isFinal
            ? `按 ${writeOrder.join(' → ')} 全部写完之后，系统长这样 —— 它不是你声明的新配置，因为有些字段根本没被刷新。`
            : `按 ${writeOrder.join(' → ')} 的顺序写，第 ${first.k} 步之后系统就长这样 —— 快照读者会在这一刻读到它。`,
          config.reload.onFailure === 'abort'
            ? '而且 onFailure=abort：如果刷新正好在这一步失败，系统会带着这个自相矛盾的配置一直跑下去。'
            : '回滚只能把状态改回去，改不掉「它曾经被读到过」这件事。',
        ],
        detail: {
          step: first.k,
          total: n,
          final: isFinal,
          order: writeOrder,
          state: Object.fromEntries(writeOrder.map((f) => [f, first.mask.has(f) ? config.to[f] : config.from[f]])),
          violations: first.violations.map((v) => ({ invariant: v.invId, expr: v.expr })),
        },
      });
    }
  }

  // ───────────────────────────── 5. 有没有安全顺序
  const comps = endpointsInvs.map((inv) => ({ inv, cmp: comparisonsOf(inv) }));
  const decomposable = comps.every((c) => c.cmp !== null);

  const isSafeOrder = (order) => {
    for (let k = 1; k <= order.length; k += 1) {
      const v = evalAll(endpointsInvs, stateFor(config, new Set(order.slice(0, k))));
      if (v.length > 0) return false;
    }
    return true;
  };

  let safeOrder = null;
  let orderUndecidable = false;

  if (!isAtomic && n > 0 && endpointsInvs.length > 0 && finalSafe) {
    if (decomposable) {
      const allCmp = comps.flatMap((c) => c.cmp);
      const holds = (invId, values) => {
        const inv = endpointsInvs.find((x) => x.id === invId);
        return evalExpr(inv.ast, values) === true;
      };
      const edges = deriveConstraints(allCmp, varying, config.from, config.to, holds);
      const topo = topoSort(writeOrder, edges, writeOrder);
      if (topo.ok) {
        if (!isSafeOrder(topo.order)) {
          // 归约是精确的，走到这里说明推导或求值有 bug —— 宁可炸掉也不要给错结论
          throw new AnalyzeError('内部不一致：拓扑序通过了约束检查，却没通过前缀检查');
        }
        safeOrder = topo.order;
      } else {
        const groups = sccs(writeOrder, edges, writeOrder)
          .filter((c) => c.length > 1)
          .map((c) => ({
            fields: c,
            edges: edgesWithin(c, edges).map((e) => ({
              before: e.before,
              after: e.after,
              invariant: e.invId,
            })),
          }));
        if (groups.length === 0) {
          throw new AnalyzeError('内部不一致：拓扑排序失败但找不到大小 ≥2 的强连通分量');
        }
        push('RL041', {
          headline: `不存在安全的写入顺序：${groups.map((g) => `{${g.fields.join('、')}}`).join(' 与 ')} 必须原子交换`,
          lines: [
            ...groups.map(
              (g) =>
                `环 {${g.fields.join(' → ')}}：${g.edges.map((e) => `${e.before} 必须先于 ${e.after}（${e.invariant}）`).join('；')}`,
            ),
            '环上的每个字段都要求另一个比它后写 —— 任何线性顺序都必然违反其中一条。这不是顺序没调好，是这条路走不通。',
          ],
          detail: { groups },
        });
      }
    } else {
      const res = searchSafeOrder(varying, isSafeOrder, { limit: ENUM_LIMIT });
      if (res.tooMany) {
        orderUndecidable = true;
        push('RL044', {
          headline: `不变量里有非二元比较，且同时刷新的字段有 ${n} 个（> ${ENUM_LIMIT}），无法判定是否存在安全顺序`,
          lines: [
            '二元比较可以翻译成先后约束、用拓扑排序精确求解；拆不开的表达式只能穷举排列，字段一多就不可行。',
            '这里只检查了你给的那个顺序，没有检查「有没有更好的顺序」。',
          ],
          detail: { varying, limit: ENUM_LIMIT },
        });
      } else if (res.ok) {
        safeOrder = res.order;
      } else {
        push('RL041', {
          headline: `不存在安全的写入顺序（已穷举全部 ${res.tried} 个排列）`,
          lines: [
            `参与排列的字段：${varying.join('、')}`,
            '这不是「没找到」，是「找遍了都没有」—— 只能靠原子交换或改读者。',
          ],
          detail: { groups: [], tried: res.tried, exhaustive: true },
        });
      }
    }
  }

  if (safeOrder && prefixViolations.length > 0) {
    const changed = safeOrder.some((f, i) => f !== writeOrder[i]);
    if (changed) {
      push('RL060', {
        headline: `存在安全的写入顺序：${safeOrder.join(' → ')}`,
        lines: [
          `现在是：${writeOrder.join(' → ')}`,
          `按新顺序写，全部 ${safeOrder.length + 1} 个前缀态逐一验证过，都不违反任何不变量。`,
        ],
        detail: { order: safeOrder, current: writeOrder },
      });
    }
  }

  // ───────────────────────────── 6. 正序回滚
  if (!isAtomic && config.reload.onFailure === 'rollback' && config.reload.rollbackOrder === 'forward') {
    // 回滚发生在「写到一半失败」之后 —— 这是这个规则全部微妙之处的来源。
    // 假设写了前 k 个之后失败（状态 = 前缀 k），然后从第 1 个开始往回撤，
    // 撤掉 j 个之后还是新值的是 order[j..k) —— 一个**区间**：起点不是 0，终点也不一定是 n。
    //
    // 把它当成后缀（k 恒等于 n）会漏掉「失败发生在中途」的一整类状态，
    // 那正是这条规则唯一能发现的东西。j=0 是前缀态，RL040 已经覆盖，所以从 j=1 起。
    let bad = null;
    for (let j = 1; j <= n && bad === null; j += 1) {
      for (let k = j; k <= n; k += 1) {
        const mask = new Set(writeOrder.slice(j, k));
        const v = evalAll(endpointsInvs, stateFor(config, mask));
        if (v.length > 0) {
          bad = { mask, j, k, violations: v };
          break;
        }
      }
    }
    if (bad) {
      const span = bad.j + 1 === bad.k ? `第 ${bad.k} 个字段` : `第 ${bad.j + 1} 到第 ${bad.k} 个字段`;
      push('RL042', {
        headline: `回滚按正序撤销会暴露违规的区间态：${formatState(config, bad.mask)}`,
        lines: [
          `违反：${bad.violations.map((v) => v.invId).join('、')}`,
          `假设刷新写完前 ${bad.k} 个字段后失败，然后从第 1 个开始往回撤：撤掉 ${bad.j} 个之后，${span}还是新值、它前面的已经回退、后面的还没写。`,
          '这个区间态不在正向前缀的集合里 —— 前面的前缀检查一次都没覆盖它。',
          '回滚必须逆序撤销：先撤最后写的那一个。',
        ],
        detail: {
          from: bad.j,
          to: bad.k,
          state: Object.fromEntries(
            writeOrder.map((f) => [f, bad.mask.has(f) ? config.to[f] : config.from[f]]),
          ),
          violations: bad.violations.map((v) => ({ invariant: v.invId, expr: v.expr })),
        },
      });
    }
  }

  // ───────────────────────────── 7. 读者能看到什么
  const prefixMasksAll = isAtomic ? [new Set(), new Set(varying)] : prefixMasks(writeOrder);
  const observations = [];

  for (const reader of config.readers) {
    const reads = reader.reads ?? config.fieldNames;
    const readSet = new Set(reads);
    const coverable = endpointsInvs.filter((inv) => inv.fields.every((f) => readSet.has(f)));
    if (coverable.length === 0) continue;

    const relevant = [];
    for (const inv of coverable) {
      for (const f of inv.fields) if (!relevant.includes(f)) relevant.push(f);
    }
    const relevantVarying = relevant.filter((f) => varying.includes(f));
    if (relevantVarying.length === 0) continue;
    if (relevantVarying.length > MASK_LIMIT) {
      throw new AnalyzeError(
        `读者 ${reader.name} 能观测到的不变量涉及 ${relevantVarying.length} 个会变的字段，超过 ${MASK_LIMIT} 个无法枚举`,
      );
    }

    const keep = new Set(relevantVarying);
    const project = (masks) => {
      const seen = new Set();
      const out = [];
      for (const m of masks) {
        const s = new Set([...m].filter((f) => keep.has(f)));
        const key = maskKey(config, s);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(s);
      }
      return out;
    };

    const prefixSet = project(prefixMasksAll);
    const prefixBadKeys = new Set();
    for (const m of prefixSet) {
      if (evalAll(coverable, stateFor(config, m)).length > 0) prefixBadKeys.add(maskKey(config, m));
    }

    let observable;
    let basis;
    if (isAtomic) {
      observable = project([new Set(), new Set(varying)]);
      basis = 'atomic';
    } else if (reader.mode === 'snapshot') {
      observable = prefixSet;
      basis = 'snapshot';
    } else if (reader.readOrder === null) {
      observable = allMasks(relevantVarying);
      basis = 'unordered';
    } else {
      const ro = reader.readOrder.filter((f) => keep.has(f));
      const wo = writeOrder.filter((f) => keep.has(f));
      observable = project(reachableMasks(ro, wo));
      basis = 'ordered';
    }

    let firstBad = null;
    let badCount = 0;
    let extraCount = 0;
    const rows = [];
    for (const m of observable) {
      const v = evalAll(coverable, stateFor(config, m));
      const isPrefix = prefixBadKeys.has(maskKey(config, m));
      if (opts.observations) {
        rows.push({
          state: formatState(config, m),
          refreshed: relevantVarying.filter((f) => m.has(f)),
          violations: v.map((x) => x.invId),
          prefix: isPrefix,
        });
      }
      if (v.length === 0) continue;
      badCount += 1;
      if (!isPrefix) {
        extraCount += 1;
        if (firstBad === null) firstBad = { mask: m, violations: v };
      }
    }
    if (opts.observations) {
      observations.push({
        reader: reader.name,
        mode: reader.mode,
        basis,
        invariants: coverable.map((x) => x.id),
        states: rows,
      });
    }

    if (basis === 'unordered' && extraCount > 0) {
      push('RL030', {
        headline: `读者 ${reader.name} 逐字段读取且没有固定顺序，能看到 ${observable.length} 个混合态（其中 ${extraCount} 个违规）`,
        lines: [
          `它读：${reads.join('、')}`,
          `第一个违规态：${formatState(config, firstBad.mask)}，违反 ${firstBad.violations.map((v) => v.invId).join('、')}`,
          '读取顺序不固定时，任意「一部分新一部分旧」的组合都可能出现 —— 与你的写入顺序无关。改写入顺序救不了它。',
        ],
        detail: {
          reader: reader.name,
          basis,
          observable: observable.length,
          violating: badCount,
          extra: extraCount,
          first: {
            state: Object.fromEntries(
              relevantVarying.map((f) => [f, firstBad.mask.has(f) ? config.to[f] : config.from[f]]),
            ),
            violations: firstBad.violations.map((v) => v.invId),
          },
        },
      });
    } else if (basis === 'ordered' && extraCount > 0) {
      const total = 1 << relevantVarying.length;
      const subsetNote =
        observable.length === total
          ? `它能观测到全部 ${total} 个混合态 —— 这个读取顺序没有帮上忙`
          : `它能观测到 ${observable.length} 个状态，是 2^${relevantVarying.length} = ${total} 的一个真子集`;
      push('RL031', {
        headline: `读者 ${reader.name} 的读取顺序让它看到 ${extraCount} 个前缀之外的违规混合态`,
        lines: [
          `读取顺序：${reader.readOrder.join(' → ')}`,
          `写入顺序：${writeOrder.join(' → ')}`,
          `${subsetNote}。`,
          `其中 ${badCount} 个违规、${extraCount} 个不在前缀态里。`,
          `第一个：${formatState(config, firstBad.mask)}，违反 ${firstBad.violations.map((v) => v.invId).join('、')}`,
        ],
        detail: {
          reader: reader.name,
          basis,
          readOrder: reader.readOrder,
          observable: observable.length,
          violating: badCount,
          extra: extraCount,
          first: {
            state: Object.fromEntries(
              relevantVarying.map((f) => [f, firstBad.mask.has(f) ? config.to[f] : config.from[f]]),
            ),
            violations: firstBad.violations.map((v) => v.invId),
          },
        },
      });
    }
  }

  // ───────────────────────────── 8. 覆盖
  const readAny = new Set();
  for (const reader of config.readers) {
    for (const f of reader.reads ?? config.fieldNames) readAny.add(f);
  }
  const unread = config.fieldNames.filter((f) => !readAny.has(f));
  if (unread.length > 0) {
    push('RL050', {
      headline: `${unread.length} 个字段没有任何读者：${unread.join('、')}`,
      lines: ['可能是死字段，也可能是读者漏了 —— 两种情况都意味着「刷新它没有收益」。'],
      detail: { fields: unread },
    });
  }

  // ───────────────────────────── 9. 因果序
  findings.sort((a, b) => {
    const ca = CAUSE.get(a.code) ?? 999;
    const cb = CAUSE.get(b.code) ?? 999;
    if (ca !== cb) return ca - cb;
    return a.seq - b.seq;
  });

  return {
    name: config.name,
    mode: config.reload.mode,
    steps: steps ?? [],
    order: writeOrder,
    varying,
    changing,
    findings,
    ...(opts.observations ? { observations } : {}),
  };
}
