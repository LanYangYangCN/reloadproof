# reloadproof

**证明你的配置热更新不会把系统推进一个违规的中间态。**

配置热更新不是「把新值写进去」这么简单。当一份配置有多个字段、几条跨字段约束、若干个随时会来读的读者时，写入过程本身就是一个状态机 —— 而状态机里的每一个可达状态，都会被某个读者真实地读到。

`reloadproof` 把这份状态机枚举出来，逐个验证你的不变量，然后回答三个问题：

1. 你声明的写入顺序，会暴露违规的中间态吗？
2. 如果会 —— 换个顺序能救吗？能的话是哪个顺序；不能的话是哪几个字段必须原子交换。
3. 读者能看到的状态，比你写入顺序产生的前缀态更多吗？

零运行时依赖、离线可跑、MIT。

---

## 它到底证明了什么

设 `n` 个字段会变。一个「逐字段写入」的过程会依次经过 `n+1` 个**前缀态**：

```
{ }  →  { f₁ }  →  { f₁,f₂ }  →  …  →  { f₁…fₙ }
```

每一层的含义是「前 k 个字段已是新值，其余还是旧值」。这是运行时真实发生的样子，不是简化。

除此之外还有两类状态：

- **无序逐字段读**的读者（读完一个字段再去读下一个，中间没有屏障）能看到 `2ⁿ` 里的**任意**子集 —— 与你的写入顺序无关。
- **正序回滚**（撤销顺序与写入顺序相同）会经过 `n-1` 个**后缀态**：撤掉前 `j` 个之后，第 `j+1` 到第 `n` 个还是新值。

三类状态合起来，就是这份配置在热更新期间可能出现的全部中间态。`reloadproof` 对每一个都跑一遍你的不变量。

### 为什么「换个顺序」这件事能被证明，而不是碰运气

如果每条不变量都能拆成**两个字段的比较** `f OP g`，那么：

- `f` 新、`g` 旧 这个混合态违规 ⇒ `g` 必须先写；
- `f` 旧、`g` 新 这个混合态违规 ⇒ `f` 必须先写；
- 两个混合态都违规 ⇒ 两条方向相反的边 ⇒ **必然成环** ⇒ 任何线性顺序都不行。

这个归约是 **sound 且 complete** 的：把每条不变量都归约成这样的边之后，拓扑排序要么给出一个真正安全的顺序，要么给出一个必须原子交换的强连通分量。不需要尝试 `n!` 个排列。

当不变量不是二元字段比较（例如 `retries * timeoutMs <= 30000`）时，归约会失效，此时退化成**真穷举**排列 —— 字段数超过 7 就弃权（退出码 3），不假装搜过。

---

## 安装

```sh
npm install -g reloadproof
```

也可以直接跑本仓库里的入口，不需要安装任何东西：

```sh
node bin/reloadproof.mjs --version
```

---

## 快速开始

一份最小配置（下面几个例子用的 `examples/fixtures/cfg-order.json` 是它的完整版，多一条超时约束）：

```json
{
  "name": "pool-resize",
  "fields": { "minReplicas": {}, "maxReplicas": {}, "timeoutMs": {} },
  "invariants": [{ "id": "I1", "expr": "minReplicas <= maxReplicas" }],
  "reload": { "mode": "sequential", "steps": ["minReplicas", "maxReplicas", "timeoutMs"] },
  "readers": [{ "name": "scaler", "mode": "snapshot" }],
  "from": { "minReplicas": 2, "maxReplicas": 8, "timeoutMs": 1000 },
  "to": { "minReplicas": 10, "maxReplicas": 12, "timeoutMs": 1000 }
}
```

顺序写反了 —— 先把下限抬到 10，此时上限还是 8：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-order.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · worker-pool · sequential

结论：violated（critical 1 / error 0 / warn 0 / info 1 / undecidable 0）
刷新顺序：minReplicas → maxReplicas → timeoutMs

[1] RL040 critical  写到第 1 步时会暴露违规状态：{ minReplicas=10* maxReplicas=8 timeoutMs=1000 }
    违反：I1
    按 minReplicas → maxReplicas → timeoutMs 的顺序写，第 1 步之后系统就长这样 —— 快照读者会在这一刻读到它。
    而且 onFailure=abort：如果刷新正好在这一步失败，系统会带着这个自相矛盾的配置一直跑下去。

[2] RL060 info  存在安全的写入顺序：maxReplicas → minReplicas → timeoutMs
    现在是：minReplicas → maxReplicas → timeoutMs
    按新顺序写，全部 4 个前缀态逐一验证过，都不违反任何不变量。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=1
```

它不但说了哪里错，还给出了安全顺序（先放大上限，再抬下限）。这条结论可以直接照做：

```bash
$ node bin/reloadproof.mjs order examples/fixtures/cfg-order.json; echo "exit=$?"
```

```text
当前顺序：minReplicas → maxReplicas → timeoutMs
安全顺序：maxReplicas → minReplicas → timeoutMs

按安全顺序写，全部 4 个前缀态都不违反任何不变量。
exit=0
```

### 有些问题换顺序救不了

把 `timeoutMs` 改名成 `requestTimeoutMs`，并声明两者必须相等。这时无论先写哪个，中间态都会破：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-atomic-needed.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · dual-write-rename · sequential

结论：violated（critical 2 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：timeoutMs → requestTimeoutMs → retries

[1] RL040 critical  写到第 1 步时会暴露违规状态：{ timeoutMs=2000* requestTimeoutMs=1000 retries=3 }
    违反：I1
    按 timeoutMs → requestTimeoutMs → retries 的顺序写，第 1 步之后系统就长这样 —— 快照读者会在这一刻读到它。
    而且 onFailure=abort：如果刷新正好在这一步失败，系统会带着这个自相矛盾的配置一直跑下去。

[2] RL041 critical  不存在安全的写入顺序：{timeoutMs、requestTimeoutMs} 必须原子交换
    环 {timeoutMs → requestTimeoutMs}：requestTimeoutMs 必须先于 timeoutMs（I1）；timeoutMs 必须先于 requestTimeoutMs（I1）
    环上的每个字段都要求另一个比它后写 —— 任何线性顺序都必然违反其中一条。这不是顺序没调好，是这条路走不通。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=1
```

```bash
$ node bin/reloadproof.mjs order examples/fixtures/cfg-atomic-needed.json; echo "exit=$?"
```

```text
不存在安全的写入顺序。必须原子交换的字段集合：
  {timeoutMs、requestTimeoutMs}
    requestTimeoutMs 必须先于 timeoutMs（I1）
    timeoutMs 必须先于 requestTimeoutMs（I1）
exit=1
```

这就是「必须原子交换」：两条方向相反的边成环，任何线性顺序都必然违反其中一条。

### 最阴的一种：写入顺序挑不出毛病，读者照样能读到坏状态

先放大上限，再抬条目数 —— 每个前缀态都合规。但一个**逐字段读、读取顺序不固定**的读者，可以在上限还是旧值的时候就读到已经抬高的条目数：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-perfield.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · metrics-scraper · sequential

结论：violated（critical 1 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：maxReplicas → minReplicas → timeoutMs

[1] RL030 critical  读者 metrics 逐字段读取且没有固定顺序，能看到 4 个混合态（其中 1 个违规）
    它读：minReplicas、maxReplicas、timeoutMs
    第一个违规态：{ minReplicas=10* maxReplicas=8 timeoutMs=1000 }，违反 I1
    读取顺序不固定时，任意「一部分新一部分旧」的组合都可能出现 —— 与你的写入顺序无关。改写入顺序救不了它。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=1
```

`trace` 子命令把读者能看到的状态逐条列出来，`✓` / `✗` 一目了然：

```bash
$ node bin/reloadproof.mjs trace examples/fixtures/cfg-perfield.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · metrics-scraper · 读者视角

读者 metrics（per-field / 逐字段读 · 无固定顺序）
  能观测到的不变量：I1
  可观测状态 4 个，其中 1 个违反不变量

  ✓ { minReplicas=2 maxReplicas=8 timeoutMs=1000 }
  ✗ { minReplicas=10* maxReplicas=8 timeoutMs=1000 }  违反 I1
  ✓ { minReplicas=2 maxReplicas=12* timeoutMs=1000 }
  ✓ { minReplicas=10* maxReplicas=12* timeoutMs=1000 }
exit=1
```

### 静默失效：字段根本没被刷新

漏掉两个字段不会报错、不会告警，日志里一切正常 —— 只有行为和配置对不上：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-stale.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · billing-worker · sequential

结论：violated（critical 1 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：maxReplicas（声明的步骤里还有 minReplicas，取值没变）
不会被刷新但取值变了：timeoutMs、retries

[1] RL021 critical  2 个会变的字段不在刷新路径上：timeoutMs、retries
    刷新步骤只覆盖：maxReplicas → minReplicas
    这些字段会永远停在启动时的值 —— 没有报错、没有告警、日志里一切正常，只有行为和配置对不上。
    如果它们确实只该在启动时读，就在 fields 里标 bootOnly: true，把意图写出来。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=1
```

### 回滚也会翻车

正序撤销（`rollbackOrder: "forward"`）会露出一个「尾巴还是新值、前面已经回退」的后缀态，它不在正向前缀的集合里：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-rollback.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · queue-drain · sequential

结论：violated（critical 1 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：minReplicas → maxReplicas → timeoutMs

[1] RL042 critical  回滚按正序撤销会暴露违规的区间态：{ minReplicas=9 maxReplicas=3* timeoutMs=1000 }
    违反：I1
    假设刷新写完前 2 个字段后失败，然后从第 1 个开始往回撤：撤掉 1 个之后，第 2 个字段还是新值、它前面的已经回退、后面的还没写。
    这个区间态不在正向前缀的集合里 —— 前面的前缀检查一次都没覆盖它。
    回滚必须逆序撤销：先撤最后写的那一个。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=1
```

### 算不出来就说算不出来

引用了一个没声明的字段 —— 这条不变量既不算成立，也不算违反：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-undeclared.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · cache-node · sequential

结论：inconclusive（critical 0 / error 0 / warn 0 / info 0 / undecidable 1）
刷新顺序：maxReplicas → minReplicas

[1] RL012 undecidable  不变量 I2 引用了未声明的字段：cacheSize
    表达式：cacheSize <= maxReplicas * 1024
    这条不变量在任何一个状态下都算不出来 —— 结论是「没算」，不是「成立」。

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=3
```

退出码是 **3**，不是 1，也不是 0。修一个可能根本不存在的违规，比不修更浪费时间。

### 干净配置长什么样

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-clean.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · api-gateway · sequential

结论：proven（critical 0 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：maxReplicas → minReplicas → timeoutMs → retries

没有发现问题。

这不是「什么都没检查」：全部可达中间态都被逐一验证过，一个都没违反不变量。
exit=0
```

注意它说的是「这不是什么都没检查」，而不是「没问题」—— 这两句话不是一回事。

---

## 配置格式

顶层只认这七个键，拼错任何一个都会直接报错（不会静默忽略）：

| 键 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 否 | 报告抬头用的名字，默认 `unnamed` |
| `fields` | 是 | 字段表。值只认 `{ "bootOnly": true }`，用来声明「只在启动时读」 |
| `invariants` | 是 | 不变量列表，每条形如 `{ "id": "I1", "expr": "...", "why": "..." }` |
| `reload` | 是 | 刷新计划：`mode` / `steps` / `onFailure` / `rollbackOrder` |
| `readers` | 是 | 读者列表：`name` / `mode` / `reads` / `readOrder` |
| `from` | 是 | 启动时的旧值，每个字段都要有 |
| `to` | 是 | 这次要落地的新值，每个字段都要有 |

`reload.mode` 只有两个值：`sequential`（逐字段写）和 `atomic`（原子交换）。`readers[].mode` 有三个：`snapshot`（取快照）、`per-field`（逐字段读）。

`readers[].readOrder` 是 `reads` 的一个排列。不写表示「读取顺序不固定」，此时读者能看到全部 `2ⁿ` 个混合态。

表达式支持 `+ - * / %`、比较、`&&`、`||`、`!`、括号。**比较是非结合的**：`a < b < c` 直接报错，不会变成 `(a < b) < c`。

---

## 规则表

| 规则 | 严重度 | 标题 |
| --- | --- | --- |
| RL010 | error | 旧配置本身违反不变量 |
| RL011 | error | 新配置本身违反不变量 |
| RL012 | undecidable | 不变量引用了未声明的字段 |
| RL013 | undecidable | 不变量表达式无法解析或求值 |
| RL014 | error | 不变量没有引用任何字段 |
| RL020 | error | 声明为原子交换，却给了逐字段写入步骤 |
| RL021 | critical | 字段不在刷新路径上，也没有声明为仅启动时读取 |
| RL023 | info | 原子交换模式下失败处理设置无意义 |
| RL024 | warn | 声明仅启动时读取的字段却出现在写入步骤里 |
| RL025 | warn | 新配置改了仅启动时读取的字段，这次刷新不会生效 |
| RL030 | critical | 读者逐字段读取且未声明读取顺序，能看到全部混合态 |
| RL031 | error | 读者声明的读取顺序让它能看到额外的违规混合态 |
| RL040 | critical | 逐字段写入会暴露违规的中间态 |
| RL041 | critical | 不存在安全的写入顺序，这些字段必须原子交换 |
| RL042 | critical | 回滚按正序撤销，会暴露违规的后缀态 |
| RL044 | undecidable | 不变量不是二元字段比较，字段数又太多，无法判定是否存在安全顺序 |
| RL050 | info | 字段没有任何读者 |
| RL060 | info | 存在安全的写入顺序 |

排序按 `causeOrder`，不按编号 —— 报告里第一条永远是最上游的那条。照着第一条去修，通常后面的会一起消失。

```bash
$ node bin/reloadproof.mjs rules; echo "exit=$?"
```

```text
reloadproof 0.1.0 · 共 18 条规则

RL010  error        旧配置本身违反不变量
RL011  error        新配置本身违反不变量
RL012  undecidable  不变量引用了未声明的字段
RL013  undecidable  不变量表达式无法解析或求值
RL014  error        不变量没有引用任何字段
RL020  error        声明为原子交换，却给了逐字段写入步骤
RL021  critical     字段不在刷新路径上，也没有声明为仅启动时读取
RL023  info         原子交换模式下失败处理设置无意义
RL024  warn         声明仅启动时读取的字段却出现在写入步骤里
RL025  warn         新配置改了仅启动时读取的字段，这次刷新不会生效
RL030  critical     读者逐字段读取且未声明读取顺序，能看到全部混合态
RL031  error        读者声明的读取顺序让它能看到额外的违规混合态
RL040  critical     逐字段写入会暴露违规的中间态
RL041  critical     不存在安全的写入顺序，这些字段必须原子交换
RL042  critical     回滚按正序撤销，会暴露违规的区间态
RL044  undecidable  不变量不是二元字段比较，字段数又太多，无法判定是否存在安全顺序
RL050  info         字段没有任何读者
RL060  info         存在安全的写入顺序

排序按 causeOrder，不按编号：报告里第一条永远是最上游的那条。
exit=0
```

看某条规则的完整说明：

```bash
$ node bin/reloadproof.mjs explain RL030; echo "exit=$?"
```

```text
RL030 · critical · 读者逐字段读取且未声明读取顺序，能看到全部混合态

为什么算问题：
  逐字段读取的读者，在写完 A、还没写 B 的那段时间里读 A 的新值和 B 的旧值。如果它的读取顺序不固定（循环、分支、并发），那么任意「一部分新一部分旧」的组合都可能出现 —— 一共 2^n 种，与你的写入顺序无关。改写入顺序救不了它。

怎么修：
  让这个读者取快照（一次拿到整份配置的引用），而不是逐个字段去读。
exit=0
```

规则码打错了也不会瞎猜：

```bash
$ node bin/reloadproof.mjs explain RL999 2>&1; echo "exit=$?"
```

```text
reloadproof 0.1.0 · 共 18 条规则

RL010  error        旧配置本身违反不变量
RL011  error        新配置本身违反不变量
RL012  undecidable  不变量引用了未声明的字段
RL013  undecidable  不变量表达式无法解析或求值
RL014  error        不变量没有引用任何字段
RL020  error        声明为原子交换，却给了逐字段写入步骤
RL021  critical     字段不在刷新路径上，也没有声明为仅启动时读取
RL023  info         原子交换模式下失败处理设置无意义
RL024  warn         声明仅启动时读取的字段却出现在写入步骤里
RL025  warn         新配置改了仅启动时读取的字段，这次刷新不会生效
RL030  critical     读者逐字段读取且未声明读取顺序，能看到全部混合态
RL031  error        读者声明的读取顺序让它能看到额外的违规混合态
RL040  critical     逐字段写入会暴露违规的中间态
RL041  critical     不存在安全的写入顺序，这些字段必须原子交换
RL042  critical     回滚按正序撤销，会暴露违规的区间态
RL044  undecidable  不变量不是二元字段比较，字段数又太多，无法判定是否存在安全顺序
RL050  info         字段没有任何读者
RL060  info         存在安全的写入顺序

排序按 causeOrder，不按编号：报告里第一条永远是最上游的那条。
没有这条规则：RL999
exit=2
```

---

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 通过：全部可达中间态都验证过，没有一条不变量被违反 |
| 1 | 发现问题：存在可达的违规状态，或者刷新计划本身自相矛盾 |
| 2 | 用法错误：参数、文件、配置格式不对（含 JSON 解析失败） |
| 3 | 证据不可信：有不变量算不出来（未声明字段 / 语法错 / 规模超限） |

**3 和 1 必须分开**：混成一个红，开发者会去修一个根本不存在的问题。

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-expr-error.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · typo-invariant · sequential

结论：inconclusive（critical 0 / error 0 / warn 0 / info 0 / undecidable 1）
刷新顺序：maxReplicas → minReplicas

[1] RL013 undecidable  不变量 I1 解析失败：表达式不完整（位置 14）
    表达式：minReplicas <=

提示：`reloadproof explain <规则码>` 看某条规则的完整说明。
exit=3
```

---

## 机器接口

`check --json` 输出稳定的 JSON，字段名不会随版本变：

```bash
$ node bin/reloadproof.mjs check examples/fixtures/cfg-stale.json --json
```

```text
{
  "tool": "reloadproof",
  "version": "0.1.0",
  "name": "billing-worker",
  "mode": "sequential",
  "order": [
    "maxReplicas"
  ],
  "varying": [
    "maxReplicas"
  ],
  "verdict": "violated",
  "counts": {
    "critical": 1,
    "error": 0,
    "warn": 0,
    "info": 0,
    "undecidable": 0
  },
  "findings": [
    {
      "code": "RL021",
      "severity": "critical",
      "headline": "2 个会变的字段不在刷新路径上：timeoutMs、retries",
      "detail": {
        "fields": [
          "timeoutMs",
          "retries"
        ]
      }
    }
  ]
}
```

从标准输入读配置，适合放进 CI 的管道里：

```bash
$ node bin/reloadproof.mjs check - < examples/fixtures/cfg-clean.json; echo "exit=$?"
```

```text
reloadproof 0.1.0 · api-gateway · sequential

结论：proven（critical 0 / error 0 / warn 0 / info 0 / undecidable 0）
刷新顺序：maxReplicas → minReplicas → timeoutMs → retries

没有发现问题。

这不是「什么都没检查」：全部可达中间态都被逐一验证过，一个都没违反不变量。
exit=0
```

---

## 与近邻的差别

检索口径（2026-12-13 实测，`in:name` 为主，`in:readme` 在这个领域基本失效）：

| 查询 | 命中 | 结果 |
| --- | --- | --- |
| `config reload in:name` | 192 | 前几名全是「触发重启」的 sidecar，没有一个是验证正确性的 |
| `hot reload in:name stars:>100` | 20 | 全是 UI / 游戏热重载 |
| `config hot reload atomic` | 9 | 全是 0–1★ 的实现库 |
| `config invariant cross field` | 0 | — |
| `atomic config swap double buffer` | 0 | — |
| `config transition invariant` | 0 | — |
| `two version config interleaving` | 0 | — |
| `config reload verification` | 10 | 噪声 |
| `reload stale field` | 7 | 噪声 |
| `partial config apply` | 2 | 噪声 |
| `config snapshot consistency` | 1 | 噪声 |

npm 侧：`reloadproof` 404（可用）、`configproof` 已被占用、`hotreload-proof` / `config-transition-check` / `reload-audit` 均 404。

读了正文的两个最近邻：

| 项目 | 它做什么 | 与本项目的差别 |
| --- | --- | --- |
| [`sadco-io/hotswap-config`](https://github.com/sadco-io/hotswap-config)（Rust，1★） | `ArcSwap` wait-free 读 + 事务式更新 + 校验失败回滚 + JSON Patch + 灰度 | 是**实现库**：帮你把原子交换做对。本项目不实现任何交换机制，只回答「你这份计划会不会暴露违规中间态」 |
| [`ctolon/dynamic-config-go`](https://github.com/ctolon/dynamic-config-go)（Go，0★） | 在 Viper 之上提供 typed / validated / atomic snapshot | 同上，实现层。它的「atomic」是承诺，本项目把这种承诺变成可检查的断言 |
| [`open-policy-agent/conftest`](https://github.com/open-policy-agent/conftest)（3.3k★） | 用 Rego 校验配置文件是否满足策略 | 只校验**单个状态**。本项目校验的是**两个状态之间的转换路径** |
| [`yannh/kubeconform`](https://github.com/yannh/kubeconform)（3.3k★） | 校验 Kubernetes 清单的 schema | 同上，单状态、schema 层 |
| [`kotary`](https://github.com/search?q=kotary)（108★） | 配额超卖检测 | 相邻领域（配额），不涉及刷新路径 |

**机制同源、对象不同**，这一点主动写清楚：上面两个 Rust/Go 库做的是「怎么原子换」，本项目做的是「你的刷新计划到底会不会暴露违规中间态」。前者是运行时设施，后者是静态证明 —— 二者可以叠加使用：`reloadproof` 告诉你哪些字段必须原子交换，`hotswap-config` 帮你真的做出来。

---

## 数量

| 项 | 数量 |
| --- | --- |
| 模块 | 11 个 |
| 规则 | 18 条 |
| 导出 | 58 个 |
| 用例 | 166 条 |
| 夹具 | 13 个 |
| 测试文件 | 10 个 |

## 四道门

发布前这几条必须全绿，缺一条都不算做完。它们对应的 npm 脚本：

| npm 脚本 | 实际执行 |
| --- | --- |
| `npm test` | `node --test` |
| `npm run demo` | `node examples/demo.mjs` |
| `npm run sync` | `node scripts/check-rules-sync.mjs` |
| `npm run check:readme` | `node scripts/check-readme-commands.mjs` |
| `npm run mutate` | `node scripts/mutate.mjs` |

```bash
$ node --test 2>&1 | grep -E "^# (tests|pass|fail)"
```

```text
# tests 166
# pass 166
# fail 0
```

```bash
$ node scripts/check-rules-sync.mjs; echo "exit=$?"
```

```text
对账通过：9 项全部一致（规则 18 条 / 导出 58 个）。
exit=0
```

```bash
$ node scripts/mutate.mjs 2>&1 | tail -4
```

```text
✓ M12 抓住 —— CLI 吞掉退出码（永远 0）
    trace：退出码跟结论走，不因为「只是看看」就恒 0

12 个变异全部被抓住，且每个都红在预期的用例上。
```

```bash
$ node examples/demo.mjs | tail -1
```

```text
6 个场景、27 组断言全部通过。
```

还有一条是 README 命令逐字节对账，它**验证不了自己** —— 让它去跑自己会无限递归。
所以那一行只作命令示意，不用 `bash` 块标出来：

```sh
node scripts/check-readme-commands.mjs
```

它验的是上面四个块：每一对「命令 + 输出」都必须逐字节一致。示例输出只能由
`node scripts/check-readme-commands.mjs --fill` 从实测结果机械生成，不允许手抄 ——
手抄的示例即使「写对了」也无法证明它是程序输出的，而看起来完全正常的那种错误最难发现。

## 已知边界

这些是**故意不做**的，不是漏了：

- **不支持动态字段集合**。`fields` 必须在配置里写死；运行期才知道有哪些字段的场景，本项目帮不上。
- **不检查并发的多个刷新**。假设同一时刻只有一次热更新在跑。两次刷新交错的状态空间是 `3ⁿ`，本项目只做 `2ⁿ`。
- **不模拟真实的时间**。读者能读到哪些状态，用「可达子集」判定，不建模锁、屏障、内存序。
- **非二元不变量只能穷举**。字段数超过 7 就弃权（`RL044`，退出码 3），不退化成抽样。
- **一次最多 16 个会变的字段**。`2ⁿ` 的枚举上限，超了直接抛错，不静默截断。
- **不判断你的不变量写得对不对**。`a <= b` 是不是你真正想表达的约束，只有你知道。

## 目录

```
src/
  rules.mjs      规则表：编号、严重度、因果序、说明、修法
  expr.mjs       表达式：词法 / 递归下降 / 求值 / 结构查询
  config.mjs     配置白名单校验与归一化
  states.mjs     状态空间：前缀态 / 后缀态 / 全子集 / 可达子集
  order.mjs      先后约束归约、拓扑排序、强连通分量、排列穷举
  analyze.mjs    分析器：产生结论与文案（渲染器只排版）
  verdict.mjs    结论与退出码
  report.mjs     渲染：check / trace / order / rules / explain / json
  cli.mjs        命令行：参数、退出码、EPIPE
  index.mjs      公开门面（58 个导出）
  version.mjs    版本号
test/            10 个测试文件，166 条用例
examples/
  fixtures/      13 个夹具，每个都对应一条规则
  demo.mjs       六个场景的走查，27 组断言
scripts/
  check-rules-sync.mjs      9 项对账
  check-readme-commands.mjs README 命令逐字节对账（--fill 机械生成）
  mutate.mjs                12 个变异，先断言基线全绿
```

## License

MIT
