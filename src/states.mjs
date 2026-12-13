/**
 * 状态空间：从「哪些字段已经是新值」这个位掩码，构造出可求值的一份配置。纯叶子模块。
 *
 * 整个工具只有一个状态表示：newSet —— 已刷新为新值的字段集合。
 * 其余字段一律是启动时的旧值。这不是简化，这是**运行时真实发生的事**：
 * 逐字段写入的过程中，系统就是这个样子。
 *
 * 两个容易写错的地方，都在这里一次性处理掉：
 *
 * 1. from[f] === to[f] 的字段不进掩码域。它刷新前后一个样，把它当维度会让
 *    「混合态」凭空多出一堆其实完全相同的状态，报出来的结论看起来更吓人但都是假的。
 *
 * 2. 不在 steps 里的字段永远保持旧值 —— 它根本不会被写。这正是 RL021 要报的那个 bug，
 *    而在状态构造这一层必须**如实**反映它：刷新结束后的状态不是 to，是 to 与 from 的混合。
 */

/** 刷新前后取值确实不同的字段（保持 fields 的声明顺序）。 */
export function changingFields(config) {
  return config.fieldNames.filter((f) => config.from[f] !== config.to[f]);
}

/**
 * 掩码域：可以处于「新值」的字段。
 *   sequential —— 只有 steps 里且确实会变的字段
 *   atomic     —— 所有确实会变的字段（一次换掉）
 */
export function varyingFields(config) {
  const changing = new Set(changingFields(config));
  if (config.reload.mode === 'atomic') {
    return config.fieldNames.filter((f) => changing.has(f));
  }
  const steps = config.reload.steps ?? [];
  return steps.filter((f) => changing.has(f));
}

/** 掩码 → 一份可求值的配置快照。 */
export function stateFor(config, newSet) {
  const out = {};
  for (const f of config.fieldNames) {
    out[f] = newSet.has(f) ? config.to[f] : config.from[f];
  }
  return out;
}

/** `{ minReplicas=10* maxReplicas=8 }`，`*` 表示这个字段已经是新值。 */
export function formatState(config, newSet) {
  const parts = config.fieldNames.map((f) => {
    const v = newSet.has(f) ? config.to[f] : config.from[f];
    return `${f}=${v}${newSet.has(f) ? '*' : ''}`;
  });
  return `{ ${parts.join(' ')} }`;
}

/** 掩码的稳定编码，用于去重与排序。 */
export function maskKey(config, newSet) {
  return config.fieldNames.filter((f) => newSet.has(f)).join('|');
}

/** 前缀态：写完前 k 个字段之后的样子。k = 0..n，共 n+1 个。 */
export function prefixMasks(order) {
  const out = [];
  for (let k = 0; k <= order.length; k += 1) out.push(new Set(order.slice(0, k)));
  return out;
}

/**
 * 区间态：order[j..k) 为新值。
 *
 * 正序回滚会走到这些状态上：写完前 k-1 个之后失败，然后从第 1 个开始往回撤，
 * 撤掉 j 个之后剩下的就是 order[j..k-1) —— 一个**连续的区间**，起点不是 0。
 * 逆序回滚只会走到 j=0 的那些，也就是前缀态。
 */
export function intervalMasks(order) {
  const out = [];
  for (let j = 0; j <= order.length; j += 1) {
    for (let k = j; k <= order.length; k += 1) out.push(new Set(order.slice(j, k)));
  }
  return out;
}

/** 全部 2^n 个子集（只用于字段数已被上游限住的情形）。 */
export function allMasks(fields) {
  const n = fields.length;
  if (n > 20) throw new RangeError(`字段太多（${n}），不枚举全部子集`);
  const out = [];
  for (let bits = 0; bits < 1 << n; bits += 1) {
    const s = new Set();
    for (let i = 0; i < n; i += 1) if (bits & (1 << i)) s.add(fields[i]);
    out.push(s);
  }
  return out;
}

/**
 * 声明了读取顺序的读者，实际能观测到哪些掩码。
 *
 * 推导（README 里也写了，因为它是本项目唯一一处不显然的数学）：
 *   把写入时刻记作 w_1 < w_2 < ... < w_n，读取时刻记作 t_f（f 是字段）。
 *   字段 f 读到新值 ⟺ t_f > w_f。
 *   读者按 readOrder 依次读，所以 t 单调递增。
 *   把 t 落在哪个「写间隔」里记为 gap g ∈ [0, n]：g 表示 t 在 w_g 与 w_{g+1} 之间。
 *   那么「读到新值」⟺ g ≥ pos_w(f)，「读到旧值」⟺ g ≤ pos_w(f) - 1。
 *   由于 t 单调，g 必须沿 readOrder 单调不减。
 *   于是可达性变成一个贪心：沿 readOrder 取满足下界的最小可行 gap。
 *
 * 结论：可达集合是 2^n 的**真子集**，而且依赖 readOrder 与 writeOrder 的相对排列。
 * 「逐字段读就一定能看到全部 2^n 种」只在读取顺序不固定时成立。
 */
export function reachableMasks(readOrder, writeOrder) {
  const n = writeOrder.length;
  const posW = new Map(writeOrder.map((f, i) => [f, i + 1]));
  for (const f of readOrder) {
    if (!posW.has(f)) throw new Error(`readOrder 里的 ${f} 不在 writeOrder 里`);
  }
  const out = [];
  for (let bits = 0; bits < 1 << n; bits += 1) {
    const wantNew = new Set();
    for (let i = 0; i < n; i += 1) if (bits & (1 << i)) wantNew.add(writeOrder[i]);
    let g = 0;
    let ok = true;
    for (const f of readOrder) {
      const p = posW.get(f);
      const lower = wantNew.has(f) ? p : 0;
      const upper = wantNew.has(f) ? n : p - 1;
      if (g < lower) g = lower;
      if (g > upper) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(wantNew);
  }
  return out;
}

/** 把掩码集合投影到给定字段上（其余字段从掩码里去掉），并按掩码去重。 */
export function projectMasks(masks, fields) {
  const keep = new Set(fields);
  const seen = new Set();
  const out = [];
  for (const m of masks) {
    const s = new Set([...m].filter((f) => keep.has(f)));
    const key = [...s].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
