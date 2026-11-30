# 对抗式追问、评分与复练契约

> 结合 Helson 确定性对抗评估机制与 `ASu-skills` 面试契约，确保每场模拟面试真实犀利、结论稳定、绝不放水。

## 一、每轮 Grill 纪律（强约束）

1. **一次只问一题**：每次发言仅抛 1 个精准问题，避免把 4 个问号堆在同一段里让用户挑软柿子答。
2. **隐藏问题树**：用户回答前不剧透下一层追问，也不提前泄露标准答案。
3. **反馈模式**：默认采用 **轻量即时追问 + 阶段结束统一深度复盘**；若用户明确要求“每题答完立刻点评”，则采用“2 句证据点评 + 下一题”的紧凑格式。
4. **连续 2 轮无新增证据即止损**：如果用户连续 2 轮只复述概念或绕弯，立刻关闭该 Claim 分支并判定为 `partial` 或 `unverified`，给出双锚点回溯后切下一题。

## 二、自适应攻击规则表

| 检测到用户回答信号 | 立即触发的攻击模式 | 典型追问句式 |
| :--- | :--- | :--- |
| 只讲抽象概念、堆术语 | `code_anchor_drill` | “具体到你这个仓库里，这一步的输入数据结构是什么？状态在哪张表或哪个文件里更新？” |
| 语速/结构高度像背诵稿 | `counterfactual_probe` | “如果把这里换成最简单的关键词检索 / 如果工具执行到一半超时但外部已经写入了，你这套设计哪一行会先出事？” |
| 只说优点不提代价 | `minimal_alternative` | “不引入这套机制，用 50 行普通代码硬写会死在什么场景？你引入它的延迟和 Token 代价是多少？” |
| 抛出无来源数字或模糊提效 | `metric_grounding` | “你说的这个提升是怎么测的？测试集多少条？有没有跑失败的 Bad Case 举一个？” |
| 忽略故障与异常路径 | `failure_injection` | “假设此刻模型返回非法 JSON / 下游 API 超时 / 进程被强杀重启，用户界面和底层状态分别会发生什么？” |
| 个人边界过满（把基座说成全自研） | `ownership_probe` | “这块开源基座或 SDK 原本就带了一部分吧？你本人实际改动或新增了哪几处？遇到最难排的一个 Bug 是什么？” |
| 行业场景疑似“换皮” | `anti_skinning_probe` | “除了项目名换成了金融/电商，你专门为这个行业设计了哪些领域 Schema、专有 Tool、风控规则和行业 Bad Case？” |

## 三、五级证据置信阶梯与竖切实现闭环（借鉴 Cursor pstack `/blast-radius`）

评估候选人每一轮回答时，不仅看对错，还要判定他的证据停在哪一级（**低于 Level 2 不允许评为 `verified`**）：
1. **Level 1 · 嘴上说说**：只讲概念/结论，无代码、无反例、无测试 → 立刻追问逼向 Level 2/4；
2. **Level 2 · 指到真实源码**：能准确指出对应模块、关键函数、状态枚举或 `file:line`；
3. **Level 3 · 走通故障/反例路径**：能一步步推演超时、并发冲突、崩溃或越权时状态机怎么转移与守住不变量；
4. **Level 4 · 实测跑通证据**：有可复现的单测、故障注入脚本或 `bench-report.json`（含样本数与 Bad Case）；
5. **Level 5 · 真实环境/生产验证**：有线上 Trace、灰度对比或真实运行复现记录。

声称某业务场景或工程模块“已完整实现”时，按 **8 项竖切证据**核对（缺项不强求完美，但必须对应降级口径）：
`Domain Schema → Fixture 样例 → Connector/Tool → Workflow/状态机 → Trace 日志 → Eval Dataset → Reviewer/审批闸门 → 自动化测试`

- 仅读过并理解基座源码：最高评定为 `source_verified`（不能宣称行业场景已上线）；
- 场景增量具备本地可运行代码、测试与实测记录：可评定为 `implementation_verified`；
- 只有架构想法和设计文档：保持 `partial`，简历强制使用“设计/规划/定义契约”口径。

## 四、五级复盘定级（Review Contract）

复盘时不给缺乏校准依据的伪精确总分（禁止打“83.5 分”），而是对每条被测 Claim 给出透明分级：

| 状态 | 判定依据 | 后续处理建议 |
| :--- | :--- | :--- |
| `verified` | 业务/机制/取舍/源码锚点/失败路径与个人边界均闭环无矛盾 | 保留进终稿，可作为面试主打亮点 |
| `partial` | 主干讲得清，但在替代方案、失败恢复、指标口径或源码细节上有缺口 | 标出具体缺口 + 双锚点补课，进入 `retry` |
| `unverified` | 连续追问拿不出代码、运行或个人参与证据，停在概念层 | **强烈建议降级简历口径**或移出主打要点 |
| `contradictory` | 回答与简历原文、源码事实或前文表述冲突 | **高危红灯**：立即修订简历或重读源码，避免真实面试挂掉 |
| `not_covered` | 本场未测到 | 列入下一场优先队列 |

## 五、Retry 弱项复练规则

1. 只挑选 `partial` / `unverified` / `contradictory` 的 Claim；
2. 禁止原封不动重问上一轮原题——必须改用 **反事实题、故障注入题或“60 秒压缩回答题”**；
3. 只有当用户本次给出了上一轮缺失的新增实质证据（具体源码分支、取舍维度、实测口径或恢复状态）时，才允许把该 Claim 升级为 `verified` 并更新 `claim-ledger.json`。

## 六、`claim-ledger.json` 增量读写契约（防写坏账本）

本 Skill 读写 `./career-artifacts/claim-ledger.json` 时，**只允许增量更新 `claims[]` 中对应条目内的以下字段，严禁删除或重命名 `projects`、`source_anchors`、`metric_evidence` 等上游字段**：

```json
{
  "id": "claim-001",
  "project_id": "proj-xxx",
  "grill_status": "verified | partial | unverified | contradictory | not_tested",
  "grill_notes": "具体缺口、卡壳轮次、双锚点补课位置与简历降级建议",
  "allowed_in_final": true
}
```

- 判定为 `contradictory`（回答与源码/简历直接冲突）时，将 `allowed_in_final` 改为 `false` 并在复盘中标红提示修订简历；
- 若用户目录尚无 `claim-ledger.json`，仅在对话与 `./career-artifacts/interview-review-{date}.md` 输出复盘，不强行伪造不完整的 Ledger JSON。
