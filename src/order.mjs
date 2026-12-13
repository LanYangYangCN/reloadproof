/**
 * 写入顺序的可解性。
 *
 * 核心归约（这是整个项目的技术支点）：
 *
 *   「存不存在一个不会暴露违规中间态的写入顺序」
 *     ⟺ 「把每条二元不变量翻译成一条先后约束之后，约束图有没有环」
 *
 * 推导：对二元比较 `f OP g`，若旧态与新态都满足（否则是 RL010/RL011），
 * 只有两个混合态可能违规：
 *   (f 新, g 旧) 违规  ⇒  g 必须先写（否则写完 f 还没写 g 的那一刻就是违规态）
 *   (f 旧, g 新) 违规  ⇒  f 必须先写
 * 两个都违规 ⇒ 两条边都进图 ⇒ 必然成环 ⇒ 任何顺序都不行。
 *
 * 这个归约是**精确的**（sound + complete），前提是每条不变量都能拆成二元字段比较。
 * 拆不开的（`retries * timeoutMs <= 30000`）只能穷举排列，字段一多就弃权（RL044）。
 *
 * 纯叶子模块。
 */

/** 有向边：before 必须先写，after 必须后写。 */
function edge(before, after, invId, kind) {
  return { before, after, invId, kind };
}

/**
 * 从二元不变量推导先后约束。
 *
 * @param comparisons [{invId, left, op, right}] 每个合取项，left/right 是 {field} 或 {const}
 * @param varying 掩码域（会变的字段）
 * @param from 旧值
 * @param to 新值
 * @param holds (invId, values) => boolean  给定取值下该合取项是否成立
 */
export function deriveConstraints(comparisons, varying, from, to, holds) {
  const varySet = new Set(varying);
  const edges = [];
  const seen = new Set();

  const push = (e) => {
    const key = `${e.before}\u0000${e.after}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(e);
  };

  for (const cmp of comparisons) {
    const lf = cmp.left.field ?? null;
    const rf = cmp.right.field ?? null;
    if (lf === null || rf === null) continue; // 一边是常量：两个取值都满足，无约束
    if (lf === rf) continue; // 同一个字段跟自己比，恒成立或恒不成立，与顺序无关
    if (!varySet.has(lf) || !varySet.has(rf)) continue; // 有一边不变，混合态只有一种

    const probe = (fNew, gNew) => {
      const values = { ...from };
      values[lf] = fNew ? to[lf] : from[lf];
      values[rf] = gNew ? to[rf] : from[rf];
      return holds(cmp.invId, values);
    };

    const newOldOk = probe(true, false); // f 新、g 旧
    const oldNewOk = probe(false, true); // f 旧、g 新

    if (!newOldOk) push(edge(rf, lf, cmp.invId, 'new-old'));
    if (!oldNewOk) push(edge(lf, rf, cmp.invId, 'old-new'));
  }

  return edges;
}

/** 邻接表。字段顺序按 prefer 排，保证输出稳定。 */
function buildGraph(fields, edges) {
  const adj = new Map(fields.map((f) => [f, []]));
  const indeg = new Map(fields.map((f) => [f, 0]));
  const incoming = new Map(fields.map((f) => [f, []]));
  for (const e of edges) {
    if (!adj.has(e.before) || !adj.has(e.after)) continue;
    adj.get(e.before).push(e);
    indeg.set(e.after, indeg.get(e.after) + 1);
    incoming.get(e.after).push(e);
  }
  return { adj, indeg, incoming };
}

/**
 * 拓扑排序。打平时优先选 prefer 里靠前的字段 ——
 * 这样给出的建议顺序尽量贴近用户原来写的顺序（改动最小）。
 *
 * 返回 {ok: true, order} 或 {ok: false, order: 已排出的部分}
 */
export function topoSort(fields, edges, prefer = fields) {
  const { adj, indeg } = buildGraph(fields, edges);
  const rank = new Map(prefer.map((f, i) => [f, i]));
  const rankOf = (f) => (rank.has(f) ? rank.get(f) : Number.MAX_SAFE_INTEGER);

  const ready = fields.filter((f) => indeg.get(f) === 0);
  ready.sort((a, b) => rankOf(a) - rankOf(b));
  const order = [];
  while (ready.length > 0) {
    const f = ready.shift();
    order.push(f);
    for (const e of adj.get(f)) {
      const d = indeg.get(e.after) - 1;
      indeg.set(e.after, d);
      if (d === 0) {
        ready.push(e.after);
        ready.sort((a, b) => rankOf(a) - rankOf(b));
      }
    }
  }
  return { ok: order.length === fields.length, order };
}

/**
 * 强连通分量（Tarjan，迭代实现，避免深递归）。
 * 返回的每个分量按 prefer 排序；分量之间按「首次出现位置」排序。
 *
 * 一个大小 ≥ 2 的分量就是「必须原子交换的字段集合」：
 * 分量内每个字段都要求另一个比它后写，任何线性顺序都必然违反其中一条边。
 */
export function sccs(fields, edges, prefer = fields) {
  const rank = new Map(prefer.map((f, i) => [f, i]));
  const rankOf = (f) => (rank.has(f) ? rank.get(f) : Number.MAX_SAFE_INTEGER);
  const { adj } = buildGraph(fields, edges);
  const succ = new Map(fields.map((f) => [f, adj.get(f).map((e) => e.after)]));

  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const out = [];

  for (const root of [...fields].sort((a, b) => rankOf(a) - rankOf(b))) {
    if (index.has(root)) continue;
    // 迭代版 Tarjan：显式栈存 (节点, 下一个待访问的邻居下标)
    const work = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      const v = frame.v;
      const nexts = succ.get(v);
      if (frame.i < nexts.length) {
        const w = nexts[frame.i];
        frame.i += 1;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter);
          counter += 1;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w)));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1].v;
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
      if (low.get(v) === index.get(v)) {
        const comp = [];
        for (;;) {
          const w = stack.pop();
          onStack.delete(w);
          comp.push(w);
          if (w === v) break;
        }
        comp.sort((a, b) => rankOf(a) - rankOf(b));
        out.push(comp);
      }
    }
  }

  out.sort((a, b) => rankOf(a[0]) - rankOf(b[0]));
  return out;
}

/** 分量内部的边（用于解释「为什么这一组必须原子交换」）。 */
export function edgesWithin(comp, edges) {
  const set = new Set(comp);
  return edges.filter((e) => set.has(e.before) && set.has(e.after));
}

/** 字典序的下一个排列；没有下一个则返回 false。 */
function nextPermutation(a) {
  let i = a.length - 2;
  while (i >= 0 && a[i] >= a[i + 1]) i -= 1;
  if (i < 0) return false;
  let j = a.length - 1;
  while (a[j] <= a[i]) j -= 1;
  [a[i], a[j]] = [a[j], a[i]];
  let lo = i + 1;
  let hi = a.length - 1;
  while (lo < hi) {
    [a[lo], a[hi]] = [a[hi], a[lo]];
    lo += 1;
    hi -= 1;
  }
  return true;
}

/**
 * 穷举全部排列，找第一个安全的顺序。
 * 只用于「不变量拆不成二元比较」的情形，且字段数有上限（默认 7，即 5040 个排列）。
 *
 * 返回 {ok: true, order, tried} 或 {ok: false, tried}
 * 注意 ok:false 的含义是**穷举完了确实没有** —— 这是证明，不是没找到。
 */
export function searchSafeOrder(fields, isSafe, { limit = 7 } = {}) {
  const n = fields.length;
  if (n === 0) return { ok: true, order: [], tried: 0 };
  if (n > limit) return { ok: false, tried: 0, tooMany: true, limit };
  const idx = fields.map((_, i) => i);
  let tried = 0;
  for (;;) {
    tried += 1;
    const order = idx.map((i) => fields[i]);
    if (isSafe(order)) return { ok: true, order, tried };
    if (!nextPermutation(idx)) break;
  }
  return { ok: false, tried };
}
