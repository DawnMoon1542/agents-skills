---
name: wf-smart-exec-plan-workflow
description: 用 Workflow 执行实现计划——接收用户给出的 plan 文档，先做文档审查与开发分支确认，再生成固定格式的 workflow 脚本、讲解 phase 编排，用户确认后一次性执行全部 Stage；脚本不压缩、不合并，结束后由调用方按 Stage 处理。用于替代 wf-smart-exec-plan 的手工逐 Task 推进，让 Stage、Task、测试先行、审查循环与验证门槛由确定性脚本编排。
---

# 用 workflow 执行实现计划

把 `wf-smart-exec-plan` 的流程固化成一份可执行的 workflow 脚本：Stage 严格串行、Task 严格串行，失败测试编写、测试审查、实现、规格与质量并行审查、提交、Stage 审查与全量验证由脚本编排。模型只负责判断，不负责决定下一步做什么。脚本不压缩 commit，也不合并分支；这两步在 workflow 结束后由调用方执行。

**开始时声明：** “我正在使用 wf-smart-exec-plan-workflow 技能生成并执行 plan 的 workflow。”

## 与 wf-smart-exec-plan 的分工

| 技能 | 适用 |
|---|---|
| `wf-smart-exec-plan` | 手工推进，主代理逐 Task 分派与判断，适合 Stage 少、需要频繁干预 |
| `wf-smart-exec-plan-workflow` | 脚本编排，主代理只在开始时审查计划与确认脚本，之后由 workflow 连续执行 |

本技能复用 wf-smart-exec-plan 的规则（分支命名、每个 Task 一个 commit、Stage amend、最终验证），不重新定义。两者不得对同一份计划同时执行。脚本不压缩 commit，也不合并分支；全部 Stage 完成且最终审查通过后，由调用方按第 7 节在 workflow 外压缩与合并。

外部实现者与最终审查的独立审查者按 [wf-model-dispatch](../wf-model-dispatch/SKILL.md) 挑选模型、调用与回退，由脚本中某个 Claude 子代理在任务内通过 Bash 调用 `CFG.dispatchScript` 完成；Workflow 的 `agent()` 不配置 `model`，始终继承主 agent。本技能不指定任何模型。

## 总体流程

```dot
digraph flow {
    "接收 plan 文档" [shape=box];
    "文档审查" [shape=box];
    "审查通过？" [shape=diamond];
    "回写缺口清单" [shape=box];
    "开发分支确认" [shape=box];
    "生成 workflow 文件" [shape=box];
    "讲解 phase 编排" [shape=box];
    "用户确认？" [shape=diamond];
    "执行 workflow" [shape=box];
    "全部通过？" [shape=diamond];
    "按 Stage 压缩" [shape=box];
    "按 Stage 合并" [shape=box];
    "报告执行结果" [shape=doublecircle];

    "接收 plan 文档" -> "文档审查";
    "文档审查" -> "审查通过？";
    "审查通过？" -> "回写缺口清单" [label="否"];
    "回写缺口清单" -> "文档审查" [label="补充后重审"];
    "审查通过？" -> "开发分支确认" [label="是"];
    "开发分支确认" -> "生成 workflow 文件";
    "生成 workflow 文件" -> "讲解 phase 编排";
    "讲解 phase 编排" -> "用户确认？";
    "用户确认？" -> "生成 workflow 文件" [label="需要调整"];
    "用户确认？" -> "执行 workflow" [label="是"];
    "执行 workflow" -> "全部通过？";
    "全部通过？" -> "按 Stage 压缩" [label="是"];
    "全部通过？" -> "报告执行结果" [label="否"];
    "按 Stage 压缩" -> "按 Stage 合并";
    "按 Stage 合并" -> "报告执行结果";
}
```

## 1. 接收输入

需要从用户处明确：

| 项 | 缺失时 |
|---|---|
| plan 文档路径（一个或多个 Stage 计划） | 停止并询问，不自行猜测计划文件 |
| wf-brainstorming 索引路径 | 询问；确实没有时记录"无索引"，此时跳过执行状态回写 |
| 设计文件路径（每个 Stage） | 询问；没有时以计划与索引为准，脚本中 `designs` 写 `null` |
| 术语表 / CONTEXT 路径 | 询问；没有时脚本中 `context` 留空 |
| 基线分支 | 询问；默认取当前分支 |

调用方（如 dev-flow）已提供并经用户确认的项不再询问，按调用方给出的值使用。

先读取全部输入文件，确认 Stage 数量与顺序。计划文件数量与索引不一致时停止，不要自行增删 Stage。

## 2. 文档审查

在生成任何脚本之前，按下表审查计划文档。发现问题时产出缺口清单并回到用户，不要带着缺口生成脚本。

| 检查项 | 不通过的表现 | 处理 |
|---|---|---|
| Stage 完整性 | 索引列出的 Stage 缺计划文件，或顺序不一致 | 停止，要求补齐 |
| 进度清单 | 缺少 `- [ ]` 条目，或条目与正文 Task 不对应 | 列出差异，要求对齐 |
| Task 原子性 | 一个 Task 跨多个无关联模块，或无法形成单个 commit | 列出需要拆分的 Task |
| Task 字段 | 缺文件范围、提交信息；行为 Task 缺测试 Step，或无需测试的 Task 缺理由与替代验证 | 列出缺失字段 |
| 执行者 | `**执行者：**` 取值不是 `主代理/Claude 子代理` 或 `外部实现者`；标为外部实现者的 Task 不满足 wf-model-dispatch“外部实现者”一节的适用条件，或缺 `**外部派发说明：**` 块、六项不全（前四项必须具体，同类位置、可复用没有时写“无”）；计划写死了模型 | 列出 Task 与缺项。字段缺失的旧计划按 `主代理/Claude 子代理` 执行，可放行；外部实现者 Task 缺派发说明时脚本会停止，必须先补齐 |
| 测试取舍 | 测试场景包含文档、源码或配置的文本断言，“已删除”断言，中间状态断言，与已有测试重复的场景，或测试名带计划编号 | 列出场景，交用户决定修改计划，或由测试编写者按测试取舍跳过并交测试审查复核 |
| 文件范围 | 同一 Task 修改了未列入范围的文件，或范围包含无关模块 | 标出冲突 |
| 验证命令 | Task 级验证命令不存在或不可运行；全量验证命令缺失 | 要求补充真实命令，不接受虚构命令 |
| 数据安全 | 涉及持久化数据但没有迁移与回滚说明 | 阻塞，要求补充 |
| 兼容层 | 计划包含新旧接口并存、adapter、双读双写、临时 schema、feature flag 分批切换 | 标出，除非设计明确要求长期兼容 |
| 设计一致性 | 计划中的接口、字段、命名与设计文件或术语表冲突 | 列出冲突点 |
| 计划外内容 | 计划实现了索引中明确排除的功能 | 标出 |

审查结论只有三种：通过、有缺口需补充、阻塞。缺口清单要给出文件路径、位置与具体缺什么，不写"计划不够详细"。

文档审查可用 subagent 并行（按 Stage 分工），每个子代理只读分配到的 Stage 文档与相关设计，返回结构化问题清单。

## 3. 开发分支确认

按 wf-smart-exec-plan 的命名规则确定开发分支 `y`，基线分支记为 `x`；调用方（如 dev-flow）已与用户确认分支名时，使用该名称，不再按下表生成：

| 计划内容 | 分支名 |
|---|---|
| 新功能 | `feat/<slug>` |
| bug 修复 | `fix/<slug>` |
| 重构 | `refactor/<slug>` |
| 纯文档 | `docs/<slug>` |
| 构建或维护 | `chore/<slug>` |
| 无法可靠分类 | `work/<slug>` |

确认事项，逐条取得用户同意后再继续：

1. 基线分支 `x` 与开发分支名 `y`
2. 同名分支是否已存在（存在时停止，不覆盖、不删除、不重置）
3. 当前工作区状态：是否只包含本需求的文档改动
4. 是否由脚本创建 `y` 并切换，还是用户自行准备
5. 需求文档是否需要先形成一个文档 commit（`IMPLEMENTATION_BASE_SHA` 从该 commit 之后开始）
6. 是否允许脚本 `git add` / `git commit`（默认允许，但需用户确认）
7. 全部 Stage 完成且最终审查通过后，是否允许按 Stage 以 `--no-ff` 合并回 `x`（压缩不在此处授权，见第 7 节）

调用方（如 dev-flow）已在决策简报中与用户确认过的条目不再重复询问，视为已取得同意，只逐条询问未确认的条目。第 2 条的同名分支检查无论是否已确认都要执行，同名分支存在时停止。

分支操作使用：

```bash
git switch -c <y>
```

不使用 Git worktree。工作区存在无关改动时停止，不执行 `git stash`、`git reset`、`git clean`。

## 4. 生成 workflow 文件

从 [templates/stage-workflow.js](templates/stage-workflow.js) 复制一份，只替换 `meta` 中的占位符与 `CFG` 配置块，其余流程编排保持原样。写入项目目录 `.claude/workflows/<slug>-stages.js`。

配置项：

| 键 | 说明 |
|---|---|
| `repo` | 仓库绝对路径 |
| `index` | wf-brainstorming 索引路径；没有时留空字符串 |
| `context` | 术语表路径；没有时留空字符串 |
| `fullVerify` | 全量验证命令，来自计划中的真实命令 |
| `devBranch` | 开发分支 `y` |
| `stages` | Stage 编号数组，如 `[1, 2, 3]` |
| `plans` | Stage 编号到计划路径的映射 |
| `designs` | Stage 编号到设计路径的映射，没有设计文件时写 `null` |
| `limits` | 审查轮次、修复 Task 上限，默认 `reviewRounds: 4`（测试审查与实现审查各自适用）、`stageRepairs: 3`、`finalRepairs: 3`（最终验证失败与收尾复审两类修复共享）、`finalReviewRounds: 2`（最终审查轮次，单独计）、`implRetries: 1` |
| `dispatchScript` | wf-model-dispatch 调用脚本的绝对路径，默认 `/Users/dawnmoon/.agents/skills/wf-model-dispatch/scripts/external-agent.sh` |
| `dispatchSkill` | wf-model-dispatch 技能文件的绝对路径，默认 `/Users/dawnmoon/.agents/skills/wf-model-dispatch/SKILL.md`；子代理在目标仓库运行，需要绝对路径才能读到挑选模型与阻断定义 |
| `dispatchDir` | 派发提示与结果文件目录（相对仓库根），默认 `tmp/dispatch`；与 `.claude/` 一样不入库，所有干净检查都豁免 |
| `efforts` | 每类调用的 reasoning effort：`phases` 按 phase 给默认值，`calls` 按调用类型覆盖；缺省时继承主 agent。`model` 不配置，始终继承主 agent。默认值见 orchestration-spec 第 9 节 |

生成时的硬性要求：

- 脚本是纯 JavaScript，不带类型注解
- `meta` 必须是纯字面量，不能出现变量、函数调用、展开或模板插值
- `meta.phases` 的标题必须与脚本中 `phase` 字段完全一致
- 仓库约定写进字符串常量（不用 `&&` 串联命令、Python 用 uv、前端用 pnpm、禁止 emoji）
- 所有子代理都经由 `call(kind, ...)` 发起，phase 与 effort 由 `CALL_PHASE` 和 `CFG.efforts` 决定；每个调用都必须带 `schema`（纯文本步骤除外）
- 外部模型只出现在外部实现者 Task 的 Implement 与最终审查两处，只通过 `CFG.dispatchScript` 调用；脚本与 CFG 中不写任何模型 ID
- Stage 与 Task 严格串行，只用顺序 `await`；唯一的 `parallel` 是 ImplReview phase 内规格与质量两个只读审查，不使用 `pipeline`

完整格式约束见 [references/orchestration-spec.md](references/orchestration-spec.md)。

## 5. 讲解 phase 编排

生成脚本后向用户说明以下内容，让用户能在执行前判断流程是否符合预期：

- 每个 phase 做什么、由谁判断、失败如何处理
- Stage 与 Task 的串行关系，为什么不能并行（同一工作区，多个实现者会互相覆盖）；ImplReview 内两个审查为什么可以并行（只读，不改工作区）
- 测试编写、测试审查与实现为什么拆成三个代理，测试取舍如何决定写哪些测试，`NOT_APPLICABLE` 适用于哪些 Task（不适用声明同样经过测试审查）
- 哪些 Task 的执行者是外部实现者：测试仍由 TestDesign 编写，Implement 的子代理派发外部模型后自己读 diff、跑测试；派发失败时换模型或自己实现，退出码 3 时停止；修复轮默认由 Claude 子代理完成
- 审查循环：测试审查打回测试编写者；规格与质量并行审查、合并问题清单统一修复、修复后两者都重审；每轮修复都是新代理，交给它原 Task 说明、本轮审查意见、上一轮报告；复审附上一轮问题；minor 只记入 concerns；上限与超限后的停止行为
- 最终审查：由独立审查者执行，阻断与建议两级，建议不阻止后续合并；最多 `finalReviewRounds` 轮，第二轮后仍有阻断项时停止，不进入 workflow 外的压缩与合并
- 每类调用的 effort 配置，哪些项继承主 agent
- Stage 验证只记录、由 Stage 审查归因；最终验证是硬门槛及其修复轮次
- Stage 结束时的 commit 处理：每个 Task 一个 commit，Stage 状态 amend 进本 Stage 最后一个 Task commit；脚本不改写 commit 历史
- 哪些情况会整体停止（工作区不干净、测试或实现阻塞、缺少红/绿阶段证据或不适用理由、审查超限、最终验证修复超限、外部调用改动 Git 状态、最终审查两轮后仍有阻断项）
- 脚本不执行合并，也不压缩 commit；全部 Stage 与最终审查通过后按第 7 节处理
- 哪些步骤会执行 Git 写操作，写操作由哪些 agent 负责
- 全部完成后产出什么报告
- 停止后如何恢复，尤其是 Task 提交前中断留下的未提交改动如何处理

讲解使用表格或阶段清单，按实际脚本内容描述，不要复制模板的通用描述。

## 6. 用户确认后执行

用户确认脚本与 phase 编排后，使用 Workflow 工具执行：

- `scriptPath` 指向生成的 `.claude/workflows/<slug>-stages.js`
- 需要限定 Stage 范围时通过 `args` 传入 `{ stages: [...] }`，模板的 `stageList` 已优先读取 `args.stages`；只跑前几个 Stage 时不会触发最终验证与最终审查
- 不要在确认前执行，也不要在执行时改动脚本内容

执行过程中不插入交互，不并行推进多个 Stage。

## 7. workflow 结束后的压缩与合并

这一节在 workflow 返回之后执行，不属于脚本。只有 `report.blocked` 为空、配置的全部 Stage 都已执行、最终验证通过且最终审查没有阻断项时才自动继续。最终审查有阻断时，只有用户明确选择合并已通过审查的 Stage 才继续，且只处理这部分 Stage。通过 `args.stages` 只跑了一部分 Stage 时不进入本节。其余情况只上报，不压缩、不合并。

7.1 记录边界与计数

确认当前在 `y` 上且工作区干净。workflow 返回的 `report.stages` 提供每个 Stage 的 `stageBaseSha` 与 `statusSha`（`index` 为空时取 `commitShas` 的最后一个），按 `<stageBaseSha>..<statusSha>` 计算原始 commit 数 `n_i`。任一 Stage 的 `n_i` 为 0 时停止并上报，无法建立合并边界。每个 Stage 的最终数量 `c_i` 为：`n_i > 15` 时取 1，否则取 `n_i`。同时记录 workflow 开始前 `x` 的 HEAD，作为 `BASE_HEAD`。

7.2 按 Stage 压缩

从最后一个 Stage 向前处理 `n_i > 15` 的 Stage：

1. 取本 Stage 的第一个 commit：`git rev-list --reverse <stageBaseSha>..<statusSha> | head -1`。此后的压缩只 rebase 更晚的 commit，不会改动本 Stage 的 `statusSha`，因此从后向前处理时它仍然有效。
2. 按 git-smart-squash 的流程展示 dry-run：Stage 编号、待合并的 commit 清单、聚合 diff 概览、拟用的提交信息。提交信息采用 `<type>: 完成 Stage <i>：<title>`，正文列出该 Stage 的 Task 范围。`newer_hash` 不是 HEAD 时必须告知用户其后的 commit 会被 rebase、SHA 会改变。
3. 用户确认后执行压缩，范围是第一个 commit 到 `statusSha`。`newer_hash` 不是 HEAD 时按 git-smart-squash 第 6 节使用覆盖 `older^..HEAD` 的 rebase todo，后续 Stage 的 commit 必须保留。压缩后用 `git diff <压缩前 HEAD> HEAD` 确认无输出；有输出说明内容发生变化，停止并上报。
4. 处理下一个更早的 Stage。`n_i <= 15` 的 Stage 跳过。

从后向前的顺序是必要的：最后一个 Stage 的 `newer_hash` 就是 HEAD；较早的 Stage 只能通过 rebase 压缩，会改写其后所有 Stage 的 SHA。更晚的 Stage 已经压缩完成，不再需要保留原来的 SHA，而未处理的更早 Stage 的 commit 数不受影响。

7.3 反推各 Stage 的最终 head

压缩完成后，从 `HEAD` 开始按 `i = n … 1` 反推：`head_i = 当前游标`，再把游标移动到 `git rev-parse <head_i>~<c_i>`。全部反推结束后，游标必须等于 `report.implementationBaseSha`；不一致时停止，不合并。最终审查有阻断、用户决定只合并已通过审查的部分 Stage 时，游标从这部分 Stage 中最后一个的 `statusSha` 开始，只反推这部分 Stage，反推结束后的游标必须等于第一个被合并 Stage 的 `stageBaseSha`。

7.4 合并

切到 `x`，确认 `git rev-parse HEAD` 等于 `BASE_HEAD`；不一致时停止并上报，不执行 rebase、reset 或强制合并。然后按 `i = 1 … n` 依次执行 `git merge --no-ff <head_i>`，合并信息为：

```text
merge: 完成 Stage <i>

集成 Stage <i> 的全部 Task、测试及进度记录。
```

每次合并成功后记录 merge SHA。出现冲突时执行 `git merge --abort`，切回 `y`，报告冲突文件与 `x`、`y` 的 HEAD，停止，不自行选择冲突内容。全部合并完成后切回 `y`，确认工作区干净，上报各 Stage 的 merge SHA。不 push，不删除分支。

7.5 压缩或合并中断

压缩到一半时，先执行 `git status` 与 `git log --oneline -5` 确认是否处于 rebase；由 git-smart-squash 按自己的规则终止冲突。合并冲突按 7.4 执行 `git merge --abort`。任何情况下都不自动执行 `git stash`、`git reset`、`git clean`、`git restore`。

## 8. 执行结果上报

workflow 返回结构化报告，包含 `implementationBaseSha`、每个 Stage 的 Task SHA 与执行者、验证结果、审查结论、`dispatches` 与 `blocked`。上报时：

- 成功完成：列出 Stage、Task 数量、各 Stage 的边界 SHA、最终验证命令与结果；执行第 7 节后再补报压缩结果与 merge commit
- 中途停止：给出停止的 Stage、Task、原因、已完成范围、工作区状态、`x` 与 `y` 的 SHA
- 汇总各 Task 的 `concerns`（`DONE_WITH_CONCERNS` 说明与未修复的 `[minor]` 意见），供人工后续处理
- 最终审查：写明轮次、是否回退为 Claude 子代理审查，列出 `finalReview.suggestions` 中未处理的建议项；两轮后仍有阻断项时列出每项的位置、触发条件与发生过程（`blocked.blockers`），说明未进入压缩与合并，交用户决定
- 多模型派发记录：按 `dispatches` 每次一行，写角色、所用模型、是否回退、结果文件路径
- 不把"部分完成"表述为成功
- 不自动 push，不删除分支

Stage 已合并到 `x` 后发生中断时不自动 revert；中间 Stage 可能处于暂时不可部署状态，如实说明剩余 Stage。

## 9. 中断恢复

| 中断位置 | 工作区状态 | 处理 |
|---|---|---|
| Task 提交前（TestDesign 到 ImplReview） | 残留该 Task 未提交的测试或实现，重跑时 preflight 会因不干净而停止 | 列出残留文件、所属 Task、已有的红/绿阶段证据，交用户决定：保留并手动完成提交后重跑，或由用户自行丢弃后重跑。外部实现者 Task 先确认外部进程已结束，再读 `dispatchDir` 下的结果文件 |
| Task 已提交、Stage 未完成 | 干净，进度清单已勾选 | 直接重跑，Scout 只会提取未勾选 Task |
| 追加修复 Task 后、修复提交前 | 计划文件与修复改动未提交 | 同“Task 提交前”，计划追加内容一并报告 |
| Stage 状态 amend 后 | 干净，进度清单已勾选 | 先确认 `y` 的 HEAD 与索引执行状态，再决定从哪个 Stage 重跑 |

脚本未改动时优先用 `resumeFromRunId` 复用已完成调用；脚本改动后必须新开 run。任何情况下都不自动执行 `git stash`、`git reset`、`git clean`、`git restore`。

## 固定编排契约

流程顺序固定，任何项目都不得增删 phase 或调整顺序：

```text
Scout → TestDesign → TestReview → TestFix → Implement → ImplReview → ImplFix → Commit → StageRev → Verify
```

| Phase | 负责 | 不负责 |
|---|---|---|
| Scout | 基线检查、Stage 基线 SHA、提取未完成 Task 全文、解析执行者与外部派发说明 | 修改文件 |
| TestDesign | 按测试取舍只写会失败的目标测试，同步修改或删除失效的旧测试；不包含必须测试行为的 Task 声明 `NOT_APPLICABLE` | 修改生产代码 |
| TestReview | 实现前审查测试是否值得写、充分、符合 Task 与设计、红阶段有效；复核不适用声明 | 修改文件 |
| TestFix | 按测试审查意见补写、修改或删除测试，保持红阶段有效 | 修改生产代码 |
| Implement | 在已有失败测试上实现功能使其转绿；外部实现者 Task 由子代理按 wf-model-dispatch 以 write 模式派发，交回后自己读 diff、跑测试并填写报告（含所用模型与是否回退） | 删改测试迎合实现、提交、切换分支 |
| ImplReview | 规格审查（缺失、多余、兼容层、数据风险）与质量审查（正确性、清晰度、测试质量）并行，两者都通过才提交；minor 不阻塞 | 修改文件 |
| ImplFix | 每轮新代理按规格与质量审查意见修复实现（交给它原 Task 说明、本轮审查意见、上一轮实现报告），修复后两个审查都重新执行；默认由 Claude 子代理完成 | 删改测试迎合实现、提交、切换分支 |
| Commit | 勾选进度、限定范围 `git add`、提交；Stage 执行状态 amend | 修改实现 |
| StageRev | Stage 整体覆盖、Task 间集成、最终状态方向、Stage 验证失败归因；最终审查（子代理按 wf-model-dispatch 派发不同厂商模型以 read 模式审查，整理为阻断与建议两级） | 修改文件 |
| Verify | 运行计划中的真实验证命令 | 修复、猜测原因 |

每个 Stage 内循环：Task 提取 → 写失败测试 → 测试审查 → 实现转绿 → 规格与质量并行审查 → 提交，直至计划中的 Task 全部完成；再执行 Stage 验证、Stage 审查与修复循环；最后一个 Stage 追加最终验证与最终审查；之后状态 amend。压缩与合并按第 7 节在 workflow 外执行。

测试与实现拆给两个独立代理：测试编写者不能改生产代码，红阶段因此是工作区里的客观事实，不是实现者的自述；实现者不能删改测试，绿阶段才有意义。正因为实现者不能改测试，测试写偏会直接把实现带偏，所以测试在实现前先经过独立的测试审查，未通过时打回测试编写者修复。

测试编写、测试审查与测试修复共用一份测试取舍口径（模板中的 `TEST_POLICY`，与 wf-test-driven-development 技能的“测试取舍”一致）：只为数据迁移与持久化、安全与权限、并发与故障恢复、跨组件契约、有分支的业务规则和缺陷回归写测试，不为文档文本、源码文本、配置存在、已删除内容、实现细节和重复用例写测试。计划测试 Step 中属于“不写测试”类别的场景由测试编写者跳过并在 summary 列出，规格审查不再把它判为缺失。不包含必须测试行为的 Task 由测试编写者返回 `NOT_APPLICABLE`，写明取舍类别和替代验证；该声明同样经过测试审查，不成立时打回补写测试。

验证分两种：

| 验证 | 时机 | 失败时 |
|---|---|---|
| Stage 验证 | 每个 Stage 的 Task 全部提交后 | 只记录，不停止。结果交给 Stage 审查判断失败属于本 Stage 缺陷（追加修复 Task）还是后续 Stage 承接的中间状态（放行） |
| 最终验证 | 最后一个 Stage 审查通过后 | 硬门槛。失败明细作为修复 Task 追加到最后一个 Stage 计划，修复后先做收尾复审，再重新完整验证；验证通过后才执行最终审查 |

收尾阶段有三类修复来源：最终验证失败、收尾复审 `NEEDS_CHANGES`、最终审查阻断项。三类修复都追加到最后一个 Stage 计划，走标准 Task 循环。最终验证失败与收尾复审两类共享 `finalRepairs` 轮次上限；最终审查由 `finalReviewRounds`（默认 2）单独限制，阻断项直接触发的那次修复不计入 `finalRepairs`，其后的收尾复审修复照常计入。收尾复审时全部 Stage 已完成，不再有“归属后续 Stage”的豁免。每轮修复与复审通过后都回到最终验证重新开始。

最终审查由独立审查者执行：StageRev 的子代理按 wf-model-dispatch 挑选与主 agent 不同厂商的模型，以 `read` 模式调用脚本，再把结果整理为 schema。发现分阻断与建议两级（定义见 wf-model-dispatch“独立审查者”一节），只有阻断项触发修复，建议项写入报告、不阻止后续合并。第一轮有阻断项时追加修复 Task 并走完整流程后进行第二轮；第二轮只核对上一轮阻断项的修复和新改动；第二轮后仍有阻断项时停止，不进入 workflow 外的压缩与合并，把剩余阻断项及触发条件上报用户。派发失败时按 wf-model-dispatch 回退为 Claude 子代理审查，并在报告中注明。Task 级与 Stage 级审查保持原有分级与 `reviewRounds`。

这与 workflow README 的验证边界一致：中间 Stage 可以暂时无法构建，最终状态必须全部通过。

## 停止条件

出现以下任一情况立即停止并上报，不自行降级或跳过：

- 工作区不干净，或当前分支不是约定的 `y`
- 测试编写者或实现者返回 BLOCKED / NEEDS_CONTEXT 且补充上下文后仍未解决
- 测试编写者未给出红阶段证据或测试文件（声明不适用时未给出理由），实现者未给出绿阶段证据
- 测试审查在轮次上限内未通过
- 规格与质量审查在轮次上限内未同时通过
- Stage 审查在修复上限内未通过（Stage 验证失败本身不停止，由审查归因）
- 收尾阶段修复（最终验证失败、收尾复审）用尽 `finalRepairs` 轮仍未通过
- 最终审查 `finalReviewRounds` 轮后仍有阻断项（不进入压缩与合并，上报剩余阻断项及触发条件）
- 外部实现者 Task 缺外部派发说明、未返回派发记录，或外部调用改动了 Git 状态（脚本退出码 3）
- 提交后工作区不干净，或暂存范围包含无关文件

## 禁止事项

- 在文档审查未通过时生成或执行脚本
- 修改模板的 phase 顺序、增删 phase、把 Stage、Task 或实现、提交步骤改成并行
- 在执行中修改脚本并使用相同 runId 掩盖改动
- 让测试编写者、实现者或审查者执行 Git 写操作
- 在脚本或 CFG 中写死模型 ID，给 Workflow `agent()` 配置 `model`，或绕过 `CFG.dispatchScript` 直接调用外部模型
- 在 workflow 脚本内合并分支或压缩 commit
- 让测试编写者或测试修复者改生产代码，或让实现者删改测试
- 使用计划中没有的验证命令
- 自动 push、删除分支、覆盖同名分支
- 自动 `git stash`、`git reset`、`git clean`
- 把审查结论、验证失败或阻塞包装成完成
