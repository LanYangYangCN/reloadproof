/**
 * 规则表 —— 结论词表与退出码的唯一来源。
 *
 * 三条纪律（写在这里，因为后面每一层都要遵守）：
 *   1. 文案在分析器生成，渲染器只排版。规则表只放「为什么错 / 怎么修」。
 *   2. 每条规则必须在 src/ 里至少有一个发射点。声明了却永不触发的规则比没有规则更糟
 *      —— 读者会以为这里被检查过了。`npm run sync` 的第 3 项会静态扫发射点。
 *   3. causeOrder 决定报告里谁排第一。它按「修的时候先动哪里」排，不按编号排。
 *      第一条永远是最上游的那条 —— 照着第一条修才不会修错地方。
 */

export const VERDICTS = Object.freeze({
  PROVEN: 'proven',
  VIOLATED: 'violated',
  INCONCLUSIVE: 'inconclusive',
  USAGE: 'usage',
});

export const EXIT_CODES = Object.freeze({
  [VERDICTS.PROVEN]: 0,
  [VERDICTS.VIOLATED]: 1,
  [VERDICTS.USAGE]: 2,
  [VERDICTS.INCONCLUSIVE]: 3,
});

export const EXIT = Object.freeze({
  PROVEN: EXIT_CODES[VERDICTS.PROVEN],
  VIOLATED: EXIT_CODES[VERDICTS.VIOLATED],
  USAGE: EXIT_CODES[VERDICTS.USAGE],
  INCONCLUSIVE: EXIT_CODES[VERDICTS.INCONCLUSIVE],
});

export const SEVERITIES = Object.freeze([
  'critical',
  'error',
  'warn',
  'info',
  'undecidable',
]);

/**
 * causeOrder 分层：
 *   10–13  前提：配置本身是否成立
 *   20–25  计划：刷新路径自不自洽
 *   30–31  读者：谁能看到哪些中间态
 *   40–44  转换：具体哪个状态违规、能不能靠排序解决
 *   50     覆盖：有没有字段根本没人读
 *   60     正向：存在安全顺序（不是问题，是可执行的建议）
 */
export const RULES = Object.freeze([
  {
    code: 'RL010',
    severity: 'error',
    causeOrder: 10,
    title: '旧配置本身违反不变量',
    why: '刷新前的状态就已经不满足你声明的约束。这不是热更新的问题，是配置发布流程的问题 —— 继续分析中间态没有意义，因为起点就是坏的。',
    fix: '先修旧配置，再回来跑这个工具。',
  },
  {
    code: 'RL011',
    severity: 'error',
    causeOrder: 11,
    title: '新配置本身违反不变量',
    why: '刷新后的目标状态不满足约束。哪怕交换是原子的、哪怕所有读者都取快照，落地之后系统照样是坏的。',
    fix: '在发布流水线里加一道「新配置必须满足全部不变量」的校验；这道校验应该在热更新之前跑。',
  },
  {
    code: 'RL012',
    severity: 'undecidable',
    causeOrder: 12,
    title: '不变量引用了未声明的字段',
    why: '约束里出现的字段不在 fields 里。我们无法为它取值，因此这条不变量在任何一个状态下都算不出来 —— 结论不是「成立」，是「没算」。',
    fix: '把字段补进 fields，或者把不变量里的名字改成已声明的字段。',
  },
  {
    code: 'RL013',
    severity: 'undecidable',
    causeOrder: 13,
    title: '不变量表达式无法解析或求值',
    why: '表达式语法不合法，或者在某个状态下求值失败（例如除零、布尔参与算术）。解析不了就不能假装它成立。',
    fix: '按 README 的表达式语法改写；算术只允许数值字段参与。',
  },
  {
    code: 'RL014',
    severity: 'error',
    causeOrder: 14,
    title: '不变量没有引用任何字段',
    why: '表达式里一个字段都没有，它不会因为配置怎么变而失败。一条永远成立的约束比没有约束更糟 —— 你会以为这里被检查过了。',
    fix: '把这条不变量改写成真正约束字段取值的表达式；如果它本来就该是常量断言，删掉。',
  },
  {
    code: 'RL020',
    severity: 'error',
    causeOrder: 20,
    title: '声明为原子交换，却给了逐字段写入步骤',
    why: 'mode=atomic 的含义是「读者只会看到旧态或新态」。同时又给 steps，说明实现里其实是逐字段写的 —— 声明与实现矛盾，读者能看到什么就无从判定。',
    fix: '要么删掉 steps（真做原子交换），要么把 mode 改成 sequential（承认是逐字段写）。',
  },
  {
    code: 'RL021',
    severity: 'critical',
    causeOrder: 21,
    title: '字段不在刷新路径上，也没有声明为仅启动时读取',
    why: '这是热更新最常见也最安静的 bug：给配置加了一个字段，忘了加进刷新路径，于是它永远停在启动时的值。没有报错、没有告警、日志里一切正常 —— 只有行为和配置对不上。',
    fix: '把它加进 steps；如果它确实只该在启动时读，就在 fields 里标 bootOnly: true，把意图写出来。',
  },
  {
    code: 'RL023',
    severity: 'info',
    causeOrder: 23,
    title: '原子交换模式下失败处理设置无意义',
    why: '原子交换没有「写了一半」这个状态，所以 onFailure 与 rollbackOrder 都不会被执行。留着它们不会造成故障，但会让读者以为存在一条失败回滚路径。',
    fix: '删掉 onFailure / rollbackOrder，或者把 mode 改成 sequential。',
  },
  {
    code: 'RL024',
    severity: 'warn',
    causeOrder: 24,
    title: '声明仅启动时读取的字段却出现在写入步骤里',
    why: '字段标了 bootOnly，刷新路径里却又写它。要么声明错，要么实现错 —— 两者都会让后来的人判断失误。',
    fix: '二者取一：要么去掉 bootOnly，要么把它从 steps 里删掉。',
  },
  {
    code: 'RL025',
    severity: 'warn',
    causeOrder: 25,
    title: '新配置改了仅启动时读取的字段，这次刷新不会生效',
    why: 'bootOnly 字段不在刷新路径上，改了也不会生效。运维改完配置、看到刷新成功、以为生效了 —— 实际要重启。这类「改了没生效」比报错更难查。',
    fix: '把这次改动标成需要重启；或者把这个字段从 bootOnly 里移出来，并接进刷新路径。',
  },
  {
    code: 'RL030',
    severity: 'critical',
    causeOrder: 30,
    title: '读者逐字段读取且未声明读取顺序，能看到全部混合态',
    why: '逐字段读取的读者，在写完 A、还没写 B 的那段时间里读 A 的新值和 B 的旧值。如果它的读取顺序不固定（循环、分支、并发），那么任意「一部分新一部分旧」的组合都可能出现 —— 一共 2^n 种，与你的写入顺序无关。改写入顺序救不了它。',
    fix: '让这个读者取快照（一次拿到整份配置的引用），而不是逐个字段去读。',
  },
  {
    code: 'RL031',
    severity: 'error',
    causeOrder: 31,
    title: '读者声明的读取顺序让它能看到额外的违规混合态',
    why: '声明了读取顺序的读者，能看到的状态是 2^n 的一个真子集 —— 但未必是安全的那部分。它的顺序决定了哪些「部分新」的组合真的会发生。',
    fix: '要么把这个读者也改成取快照，要么调整它的读取顺序（让会违规的组合落在它读不到的位置）。后者更脆，前者更稳。',
  },
  {
    code: 'RL040',
    severity: 'critical',
    causeOrder: 40,
    title: '逐字段写入会暴露违规的中间态',
    why: '按你给的 steps 顺序写，写到第 k 步时系统处于「前 k 个字段已是新值、其余还是旧值」的状态。这个状态本身违反了你声明的不变量，而它是真实可达的 —— 快照读者会在这一刻读到它。如果 onFailure=abort，这个状态还会在刷新失败后**一直留着**。',
    fix: '按 RL060 给出的安全顺序改写；如果没有安全顺序，见 RL041。',
  },
  {
    code: 'RL041',
    severity: 'critical',
    causeOrder: 41,
    title: '不存在安全的写入顺序，这些字段必须原子交换',
    why: '把「哪两个字段不能处于混合态」翻译成先后约束之后，约束图里出现了环：环上的每个字段都要求另一个比它后写。任何线性顺序都必然违反其中一条 —— 这不是顺序没调好，是这条路走不通。',
    fix: '把同一个环里的字段打包成一次原子交换（一个不可变对象、一次指针替换），而不是逐个赋值。',
  },
  {
    code: 'RL042',
    severity: 'critical',
    causeOrder: 42,
    title: '回滚按正序撤销，会暴露违规的区间态',
    why: '回滚发生在「写到一半失败」之后，所以回滚途中的状态是**区间**：写了前 k 个之后失败，从第 1 个开始往回撤，撤掉 j 个之后还是新值的是第 j+1 到第 k 个 —— 起点不是 0，终点也不一定是 n。它不在正向前缀的集合里，因此前面的前缀检查一次都没覆盖它。逆序撤销只会经过前缀态，是安全的。',
    fix: '把 rollbackOrder 改成 reverse（默认值），或者直接删掉这个字段。',
  },
  {
    code: 'RL044',
    severity: 'undecidable',
    causeOrder: 44,
    title: '不变量不是二元字段比较，字段数又太多，无法判定是否存在安全顺序',
    why: '二元比较可以翻译成先后约束、用拓扑排序精确求解。三元及以上的表达式（例如 retries * timeoutMs <= 30000）只能靠穷举排列，字段一多就不可行。我们只检查了你给的那个顺序，没有检查「有没有更好的顺序」。',
    fix: '把这条不变量拆成若干二元比较；或者减少同时刷新的字段数。',
  },
  {
    code: 'RL050',
    severity: 'info',
    causeOrder: 50,
    title: '字段没有任何读者',
    why: '声明了、会刷新、但没有任何读者读它。可能是死字段，也可能是读者漏了 —— 两种情况都值得看一眼，因为它同时意味着「刷新它没有收益」。',
    fix: '删掉这个字段，或者补上读它的地方。',
  },
  {
    code: 'RL060',
    severity: 'info',
    causeOrder: 60,
    title: '存在安全的写入顺序',
    why: '当前顺序会暴露违规中间态，但换一个顺序就不会。这是一个可执行的结论，不是「大概能行」：给出的顺序对全部 n+1 个前缀态逐一验证过。',
    fix: '把 steps 改成这里给出的顺序。',
  },
]);

const BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export function ruleOf(code) {
  return BY_CODE.get(code) ?? null;
}

export function ruleCodes() {
  return RULES.map((r) => r.code);
}
