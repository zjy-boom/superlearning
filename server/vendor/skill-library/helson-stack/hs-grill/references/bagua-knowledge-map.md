# 八股知识定位与避坑口径地图（卡壳双锚点回溯）

> 当学员在 `/hs-grill` 中某类原理题答不上来、答浅了或踩了常见选型坑时，直接映射到对应知识模块，并给出 2 句标准纠偏方向（具体代码锚点同步结合当前工作区 `file:line` 给出）。

| 面试卡壳主题 | 对应知识模块（飞书八股 & 7天认知速通地图） | 面试高频失分点与标准纠偏方向 |
| :--- | :--- | :--- |
| **Chatbot / Workflow / Agent 边界与架构选型** | `模块 01 · AI Agent 基础概念`<br/>`7天地图 Day 0 / Day 3`<br/>`附页 · 技术选型避坑卡` | **纠偏**：工业级落地优先「轻量 Harness + 单 Agent 编排」，不要无脑堆 LangGraph 或重型 Multi-Agent；只有满足“强确定性合规节点 / 独立上下文窗口隔离 / 异构权限隔离”才升级图编排或多智能体。 |
| **LLM API、Prompt 协议与知识供给（RAG vs LLM Wiki）** | `模块 03 · RAG 技术`<br/>`7天地图 Day 1` | **纠偏**：别把所有知识都丢给向量库！要能讲清「上下文直塞 vs 传统向量 RAG vs 结构化 LLM Wiki / 文件检索」的选型矩阵，以及多源检索的 Provenance（溯源）与 Freshness（时效性）契约。 |
| **Tool Calling、多工具治理与 MCP vs CLI** | `模块 04 · 工具调用`<br/>`7天地图 Day 2` | **纠偏**：讲清 Tool Schema 校验（如 Zod）、多工具动态裁剪（防工具面爆炸稀释注意力）、**Tool vs MCP vs CLI 选型边界**（有现成成熟 CLI 时无需强行套 MCP；跨系统多租户标准化能力才上 MCP），以及读/写工具风险分级。 |
| **Agent Loop、任务规划与 Sub-agent 隔离** | `模块 06 · 多智能体系统`<br/>`7天地图 Day 3` | **纠偏**：Agent Loop 的核心不在死循环，而在**停止条件、最大步数、Abort 取消、预算控制与异常收敛**；Sub-agent 的首要价值不是“角色扮演”，而是**隔离脏上下文与限制工具权限面**。 |
| **Memory 分层、Session 持久化与 Context 压缩** | `模块 05 · 记忆系统`<br/>`7天地图 Day 4` | **纠偏**：区分瞬时 Workspace Context、会话短期记忆、跨会话长期记忆（如 Mem0/SQLite/PG）和 Case Memory；Compaction 压缩必须讲清**保留 System 约束 + 摘要裁剪 + 防止上下文腐烂与关键约束丢失**。 |
| **Harness 外壳与 Agent Eval 评测体系** | `模块 10 · Agent 评测`<br/>`7天地图 Day 5` | **纠偏**：Harness 是模型之外的工程外壳；Eval 不能只靠肉眼看几条 case，要讲清 **Golden Dataset + 轨迹评测 + 确定性断言 & LLM-as-a-Judge 双层评估 + 失败归因回流到 Prompt/工具/编排**。 |
| **Trace 可观测性、HITL 与权限安全护栏** | `模块 11 · Agent 权限设计`<br/>`7天地图 Day 6` | **纠偏**：不能靠 System Prompt 嘴上说“请勿执行危险操作”！高危写操作必须把权限下沉到代码层（`PreToolUse` / `Proposals`），实现 **`allow / ask / deny` 权限三件套**、参数校验、Prompt Injection 防护、Token 预算与 Trace/Span 全链路可还原。 |
| **长任务 Durable 执行、幂等与模糊失败恢复** | `生产可靠性专题`（MiniClaw / OpenDot 核心） | **纠偏**：区分只读、幂等、需回执、不确定四类工具副作用；面对“外部已执行但回执丢失”的模糊失败，绝不能盲目自动重试，必须拆分状态账本并将异常收敛至 `uncertain` 冻结态或通过单写者锁 + Checkpoint 断点续跑。 |

## 双锚点定位输出格式（在 Grill 卡壳或 Review 时使用）

```markdown
- **暴露薄弱点**：<具体没答清的问题>
- **原理回溯（八股锚点）**：<上表对应模块名> —— <2 句直击得分点的核心纠偏>
- **源码回溯（代码锚点）**：`<repo-relative-path:Lstart-Lend>`（`<symbol>`）—— 建议打开该处确认 <具体分支/状态逻辑>
- **简历处置建议**：`保留待补证` / `立即降级为：<更稳妥口径>`
```
