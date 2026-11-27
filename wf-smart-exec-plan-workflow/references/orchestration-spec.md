# Workflow 编排规范

本文件是 `wf-smart-exec-plan-workflow` 生成脚本时的固定契约。生成新脚本时只允许替换占位符与 `CFG` 配置块，下列结构、phase 名称、顺序、schema 与停止条件保持不变。

## 1. 文件约定

- 位置：项目内 `.claude/workflows/<slug>-stages.js`
- 语言：纯 JavaScript，不带 TypeScript 注解
- 顶层必须先声明 `export const meta`
- 配置集中在单个 `CFG` 常量，流程代码不出现散落的硬编码路径与分支名
- `CFG.dispatchScript`、`CFG.dispatchSkill`、`CFG.dispatchDir` 指向 wf-model-dispatch 的脚本、技能文件与派发文件目录；模板与生成的脚本都不写任何模型 ID

## 2. meta 结构

```js
export const meta = {
  name: '<slug>-stages',
  description: '<一句话说明执行哪个需求的哪个 Stage 区间>',
  whenToUse: '<计划文件路径或触发场景>',
  phases: [
    { title: 'Scout', detail: '...' },
    { title: 'TestDesign', detail: '...' },
    { title: 'TestReview', detail: '...' },
    { title: 'TestFix', detail: '...' },
    { title: 'Implement', detail: '...' },
    { title: 'ImplReview', detail: '...' },
    { title: 'ImplFix', detail: '...' },
    { title: 'Commit', detail: '...' },
    { title: 'StageRev', detail: '...' },
    { title: 'Verify', detail: '...' },
    { title: 'Merge', detail: '...' },
  ],
}
```

硬性要求：

- `meta` 是纯字面量：不能出现变量、函数调用、对象展开、模板字符串插值
- `phases` 十一项固定，标题与 `phase` 字段完全一致，不增不减
- `Phase` 名称按此顺序出现，最终审查复用 `StageRev` phase，不新增 `FinalReview`

## 3. Phase 契约

| 顺序 | Phase | 输入 | 输出 schema | 允许 Git 写操作 |
|---|---|---|---|---|
| 1 | Scout | 分支、HEAD、工作区状态；计划进度清单、每个 Task 的执行者与外部派发说明 | `PREFLIGHT_SCHEMA`、`TASK_LIST_SCHEMA` | 否 |
| 2 | TestDesign | Task 全文、设计、术语表、允许文件 | `TEST_SCHEMA` | 否 |
| 3 | TestReview | Task 全文、设计、测试报告（状态、测试文件、红阶段记录或不适用理由）、baseSha | `TEST_REVIEW_SCHEMA` | 否 |
| 4 | TestFix | Task 全文、本轮测试审查意见、上一轮测试报告 | `TEST_SCHEMA` | 否 |
| 5 | Implement | Task 全文、测试报告（红阶段与测试文件，或不适用理由）；外部实现者 Task 另有外部派发说明 | `IMPL_SCHEMA`（外部实现者 Task 含 `dispatch`） | 否（外部模型以 write 模式运行，同样不能提交） |
| 6 | ImplReview | Task 全文、BASE_SHA、实现者报告、测试报告、红/绿阶段结果 | `SPEC_SCHEMA`、`QUALITY_SCHEMA` | 否 |
| 7 | ImplFix | Task 全文、本轮规格与质量审查意见、上一轮实现报告、测试报告 | `IMPL_SCHEMA` | 否 |
| 8 | Commit | Task 提交信息、审查结论；需求索引执行状态 | `COMMIT_SCHEMA` | 是：`git add`、`git commit`、`git commit --amend` |
| 9 | StageRev | STAGE_BASE_SHA..HEAD、设计、计划、Stage 验证结果；最终审查另有最终验证结果、审查轮次、上一轮阻断项 | `STAGE_REVIEW_SCHEMA`、`FINAL_SCHEMA` | 否 |
| 10 | Verify | 计划中的真实验证命令 | `VERIFY_SCHEMA` | 否 |
| 11 | Merge | 基线分支期望 HEAD、开发分支 | `MERGE_SCHEMA` | 是：`git switch`、`git merge` |

`mergeEnabled=false` 时跳过 Merge phase，`devBranch` 与 `baseBranch` 同名时必须设为 `false`，否则脚本在基线检查前停止。Stage 状态 amend 在 Commit phase 执行，与是否合并无关。

TestDesign、TestReview 与 Implement 由三个独立代理完成：

- 测试编写者按测试取舍（模板中的 `TEST_POLICY`）只写会失败的目标测试，运行后在 `redPhase` 记录失败原因，确认是功能缺失而不是语法或导入错误；计划中属于“不写测试”类别的场景跳过并在 `summary` 列出；只验证本 Task 改变或删除的行为的旧测试同步修改或删除；不得修改生产代码
- 测试审查者在实现之前检查测试的必要性（是否值得写）、充分性、与 Task 和设计的一致性、红阶段有效性；未通过时把问题打回测试编写者修复（测试修复归属 TestFix phase），复审通过才进入 Implement
- 不包含必须测试行为的 Task（纯文档、配置、样式、无逻辑代码、删除行为、纯测试整理）返回 `NOT_APPLICABLE`，在 `redPhase` 写明取舍类别与替代验证；该声明同样进入 TestReview，复核通过后实现者照常执行
- 实现者拿到测试文件清单与红阶段输出，只改生产代码使其转绿，在 `greenPhase` 记录真实输出；不得删改、跳过或放宽测试
- 两者都返回 BLOCKED / NEEDS_CONTEXT 时各自最多补充 `implRetries` 次上下文，每次交给新代理
- Task 审查范围从测试编写者返回的 `baseSha` 起算，测试与实现差异一并审查

### 执行者与多模型派发

外部模型只能由某个 Claude 子代理在其任务内通过 Bash 调用 `CFG.dispatchScript` 使用。Workflow 的 `agent()` 不配置 `model`，始终继承主 agent；挑选模型、派发说明与失败回退一律按 `CFG.dispatchSkill`（wf-model-dispatch），模板不指定模型。

执行者字段：

- Scout 解析每个 Task 的 `**执行者：**` 行，必须连同 `**` 与全角冒号整体匹配（计划头部的 `> **执行者须知：**` 不是该字段），写入 `TASK_LIST_SCHEMA.tasks[].executor`；取值只有 `主代理/Claude 子代理` 与 `外部实现者`，字段缺失或取值非法时按 `主代理/Claude 子代理` 处理。
- 执行者为 `外部实现者` 时，Scout 把 `**外部派发说明：**` 块的六个列表项原文写入 `dispatchNotes`；其余 Task 为空字符串。外部实现者 Task 的 `dispatchNotes` 为空时脚本停止，不降级为 Claude 子代理。
- 脚本只把 `executor` 恰好等于 `外部实现者` 的 Task 视为外部实现者 Task。
- Stage 审查、收尾复审与最终审查追加的修复 Task 一律写 `**执行者：** 主代理/Claude 子代理`：修复审查发现属于 wf-model-dispatch 规定由主代理或 Claude 子代理完成的工作。

外部实现者 Task 的 Implement（调用类型仍为 `impl`，phase 与 label 不变，提示换为 `implExternalPrompt`）：

1. 红阶段测试仍由 TestDesign 的 Claude 子代理编写并经过 TestReview；外部模型只负责让测试转绿，不得删改测试。
2. Implement 的 Claude 子代理记录派发前快照，按 wf-model-dispatch“挑选模型”“外部实现者”两节挑选模型（模型列表无法读取或没有符合条件的模型时按派发失败处理），把 Task 全文、外部派发说明、失败测试清单与红阶段、允许文件、验收范围、实现要求、Git 限制、停止条件与返回格式写入 `CFG.dispatchDir` 下的提示文件，以 `write` 模式调用脚本；Bash 调用的 timeout 设为 600000 毫秒。
3. 退出码 0：交回后由该子代理自己读取相对 Task BASE_SHA 的完整 diff 与新增未跟踪文件、比对测试文件是否被改、运行 Task 规定的测试，以自己的运行结果填写 `greenPhase`；外部报告只作参考。外部模型返回 BLOCKED / NEEDS_CONTEXT 时该子代理同样返回，由 `implRetries` 补上下文后重新派发。
4. 退出码 2：按 wf-model-dispatch 换模型重试，最多换两次；仍失败时由该子代理自己实现，`dispatch.fallback=true`，`note` 写明失败模型、错误摘要与回退方式。
5. 退出码 3：立即返回 BLOCKED 并置 `dispatch.gitStateChanged=true`，不重试、不自己实现、不尝试恢复；脚本不再补上下文重试，直接停止。
6. `IMPL_SCHEMA.dispatch` 记录角色、runner、所用模型、是否回退、结果文件与说明；外部实现者 Task 缺 `dispatch` 时停止。派发记录取自首次实现的报告，写入 `report.dispatches` 与该 Task 的报告。

修复轮默认由 Claude 子代理完成：ImplFix 不派发外部模型，即使首次实现由外部实现者完成。

派发产生的提示文件与结果文件写在 `CFG.dispatchDir`（默认 `tmp/dispatch`，沿用 wf-model-dispatch 约定），与 `.claude/` 一样不入库：所有干净检查（preflight、Scout、提交、状态 amend、合并）与 Task 审查都豁免这两个目录，提示中共用 `LOCAL_FILES_NOTE`，Scout 与 preflight 的结果在脚本中再按目录前缀过滤一次。判断干净时必须用 `git status --short --untracked-files=all` 并列出完整路径：默认输出会把未跟踪的整个 `tmp/` 折叠成 `?? tmp/`，无法按目录前缀豁免；不得改为豁免整个 `tmp/`。

## 4. 串行约束

Stage 严格串行，Task 严格串行。原因不是流程偏好，而是所有 agent 共享同一个工作区：

- 两个实现者同时修改同一仓库会互相覆盖彼此的编辑
- Task 的审查范围是 `TASK_BASE_SHA..工作区`，并行会让差异混入其他 Task
- 提交必须一次只包含当前 Task 的文件
- Stage 审查的范围是 `STAGE_BASE_SHA..HEAD`，并行提交会破坏边界

因此脚本中：

- 禁止对实现、修复、提交、Stage 审查相关步骤使用 `parallel()`，全程不使用 `pipeline()`
- 唯一允许的 `parallel()` 是 ImplReview phase 内同一轮的规格审查与质量审查：两者只读，审查同一份工作区快照，不会互相干扰
- TestReview 只有一个审查者，串行执行
- 不使用 `isolation: 'worktree'`：本流程依赖单一工作区与线性历史

## 5. 审查循环

Task 内两个审查循环，顺序固定：

```text
TestDesign → TestReview ─ 通过 → Implement → ImplReview（spec ∥ quality）─ 通过 → Commit
                 └─ 未通过 → TestFix → 复审                  └─ 未通过 → ImplFix → 并行复审
```

两个循环共用的规则：

- 复审时附上上一轮问题清单：审查者先逐条确认是否解决，再检查修复是否引入新问题；上一轮已审查过且未提出的代码，复审时不再新增问题，除非属于阻塞级缺陷（规格缺失、数据风险、critical）
- 轮次上限为 `reviewRounds`；最后一轮仍未通过时不再修复，直接停止并上报最后一轮问题清单
- 修复失败（BLOCKED / NEEDS_CONTEXT）即停止，不上报通过
- 每轮修复都是新代理（每次 `call()` 都新建代理，不续接上一轮），因此修复提示必须交齐三项材料：原 Task 完整说明、本轮审查意见原文、上一轮报告（TestFix 为上一轮测试报告，ImplFix 为上一轮实现报告），并写明工作区已有上一轮未提交改动，先读 `git status --short` 与 `git diff BASE_SHA`，在现有改动上修复
- `baseSha` 始终保持测试编写者返回的原值，保证审查范围不漂移

测试审查循环：

- 问题取 `necessary`、`sufficient`、`alignment`、`redValidity`，分别加 `[必要性]`、`[充分性]`、`[一致性]`、`[红阶段]` 前缀
- 修复者只改测试文件。修复后给出 `TESTS_WRITTEN` 时必须带红阶段证据与完整测试文件清单；删除或合并测试后不再有新增或修改的测试时给出 `NOT_APPLICABLE` 并写明理由；缺证据即停止
- 不适用声明不成立时，审查者把需要补写的测试场景写入 `sufficient`，由修复者补写后转为 `TESTS_WRITTEN` 再复审

实现审查循环：

- 两个审查都返回后再判断，任一无返回即停止
- 阻塞问题只有规格问题（`missing`、`extra`、`designDeviations`、`dataRisks`）与质量问题中的 `critical`、`important`，分别加 `[规格]`、`[质量]` 前缀合并为一份清单，交给同一个修复者
- `minor` 不触发修复：只有 minor 时按通过处理，最后一轮的 minor 以 `[minor]` 前缀写入该 Task 的 `concerns`，留待人工处理
- 修复后两个审查都重新执行，即使上一轮其中一方已通过，因为修复可能破坏它的结论

Stage 审查循环：

- 审查者同时拿到 Stage 验证结果，判断失败属于本 Stage 缺陷还是计划中后续 Stage 承接的中间状态；前者判 `NEEDS_CHANGES`，后者可以放行并在 `integration` 中写明承接 Stage
- 循环只由审查 `verdict` 驱动，Stage 验证失败本身不停止流程
- `NEEDS_CHANGES` 时由审查者给出 `issues` 与 `fixTasks` 草案
- 修复 Task 追加进计划文件，单独提交后重新扫描未完成 Task
- 修复后重新执行 Stage 验证与 Stage 审查，复审时附上上一轮问题清单
- 超过 `stageRepairs` 停止

最终验证与最终审查循环：

- 只在配置中最后一个 Stage 执行，且 Stage 审查通过之后、状态 amend 与合并之前；通过 `args.stages` 只跑前几个 Stage 时不执行
- 最终验证是硬门槛：失败时把失败明细作为修复 Task 追加到最后一个 Stage 计划，走完整 Task 循环
- 每轮收尾修复提交后执行收尾复审（`stageReviewPrompt` 的 `finalState=true`）：此时已是最终状态，不再有“归属后续 Stage”的豁免；复审 `NEEDS_CHANGES` 时按其 `fixTasks` 继续修复
- 复审通过后回到最终验证；最终审查只在最终验证通过后执行
- 最终验证失败与收尾复审 `NEEDS_CHANGES` 两类修复共享 `finalRepairs` 轮次上限（默认 3），上限用尽仍未通过即停止，原因写明是哪类修复超限

最终审查（`finalReview` 调用，复用 StageRev phase）：

- 由独立审查者执行：该调用的 Claude 子代理按 wf-model-dispatch“挑选模型”“独立审查者”两节挑选与自身模型（继承主 agent）不同厂商的模型，以 `read` 模式调用 `CFG.dispatchScript`，再把结果整理为 `FINAL_SCHEMA`。提示文件须原文粘贴 wf-model-dispatch 中阻断与建议的定义，模板不复制规则正文
- 发现分阻断与建议两级，定义以 wf-model-dispatch“独立审查者”一节为准。子代理逐项核实外部模型提出的阻断项，核实不成立的转入 `suggestions` 并写明理由，不自行新增阻断项
- 是否通过只看 `blockers`：为空即通过，`suggestions` 写入报告，不阻止合并；`verdict` 与 `blockers` 不一致时以 `blockers` 为准
- 轮次上限为 `finalReviewRounds`（默认 2），与 `finalRepairs` 分开计。第一轮有阻断项时，按 `fixTasks` 为阻断项追加修复 Task，走完整 Task 循环、收尾复审与最终验证后进行第二轮；最终审查触发的这次修复不计入 `finalRepairs`，其后的收尾复审修复与验证失败修复照常计入
- 第二轮只核对上一轮阻断项的修复和 `第一轮 HEAD..当前 HEAD` 范围内的改动，不重新审查未改动的部分；脚本读不到真实 HEAD SHA 时停止，因为无法限定第二轮范围
- 第二轮后仍有阻断项时停止修复：写入 `blocked`（附剩余阻断项及触发条件），不执行最后一个 Stage 的状态 amend 与合并，交用户决定
- 派发失败（换模型两次仍失败）时由该子代理自己审查，即回退为 Claude 子代理审查，`dispatch.fallback=true` 并在 `note` 中注明失败模型与错误摘要；每轮的派发记录写入 `report.dispatches`
- Task 级（测试审查、规格与质量审查）与 Stage 级审查保持原有分级与 `reviewRounds` / `stageRepairs`，两级分类与两轮上限只用于最终审查

## 6. 提交规则

Task commit：

1. 勾选计划进度清单中该 Task 的 `- [ ]` 为 `- [x]`，只改这一行
2. `git status --short --untracked-files=all` 确认只包含本 Task 的代码、测试与计划进度；`.claude/` 与 `CFG.dispatchDir` 下的本地文件不算脏、不得 `git add`
3. 按文件列表逐个 `git add`，禁止 `git add -A` 与 `git add .`
4. 使用计划中的提交信息，正文末尾追加 `Co-Authored-By` trailer
5. 提交后确认工作区干净并返回 SHA

Stage 状态更新：

1. 修改需求索引中的执行状态行
2. 确认只有该文件变化
3. `git commit --amend --no-edit` 合入本 Stage 最后一个 Task commit
4. 该更新不形成独立 commit

合并：

- 切到 `x`，确认 HEAD 等于记录的期望值
- `git merge --no-ff <y>`
- 合并信息使用 `merge: 完成 <功能> Stage N` 加中文正文
- 冲突时 `git merge --abort`，切回 `y`，报告冲突文件与两个 SHA，停止
- 合并后切回 `y` 继续下一 Stage，`y` 不需要合并刚产生的 merge commit

## 7. 停止条件与上报

必须停止并上报的情况：

| 条件 | 上报内容 |
|---|---|
| 当前分支不是 `y` | 实际分支、期望分支 |
| 工作区不干净 | 具体文件列表 |
| 实现阻塞 | Stage、Task、原因、已完成范围 |
| 审查超限 | 最后一轮问题清单 |
| 外部实现者 Task 缺外部派发说明 | Stage、Task；计划应在文档审查阶段补齐 |
| 外部调用改动 Git 状态（退出码 3） | 调用前后的 HEAD 与分支、reflog 摘要；不重试、不自动恢复 |
| 外部实现者 Task 未返回派发记录 | Stage、Task |
| 测试或实现缺证据 | 缺失的红阶段、测试文件或绿阶段 |
| 收尾修复超限（`finalRepairs`，只计最终验证失败与收尾复审） | 超限的修复来源、最后一轮问题；验证失败时附命令、输出片段、失败项 |
| Stage 审查未通过 | 未解决的设计覆盖或集成问题 |
| 最终审查 `finalReviewRounds` 轮后仍有阻断项 | 剩余阻断项的位置、问题、触发条件、发生过程（`blocked.blockers`）与 `FINAL_SCHEMA` 全部字段；最后一个 Stage 未 amend、未合并，交用户决定 |
| 最终审查无返回，或读不到审查用的 HEAD SHA | 轮次与原因 |
| 合并冲突 | 冲突文件、`x` 与 `y` 的 SHA |
| 基线 HEAD 变化 | 期望 SHA 与实际 SHA |

返回对象固定包含：

```js
{
  implementationBaseSha,
  stages: [{ stage, title, stageBaseSha, tasks: [{ id, sha, concerns, executor, dispatch }], commitShas, stageReview, verify, statusSha, merge }],
  blocked: { stage, task?, reason, dirtyFiles?, blockers? } | null,
  finalVerify,
  finalReview, // 最后一轮最终审查，suggestions 为未处理的建议项
  dispatches: [{ stage, task, role, runner, model, fallback, gitStateChanged, resultFile, note }],
}
```

## 8. Schema 清单

以下 schema 为固定签名，字段名不得改动，下游步骤按字段名汇总问题：

| Schema | 关键字段 |
|---|---|
| `PREFLIGHT_SCHEMA` | `branch`、`headSha`、`clean`、`dirtyFiles`、`branchMatches` |
| `TASK_LIST_SCHEMA` | `stage`、`stageTitle`、`headSha`、`clean`、`dirtyFiles`、`tasks[]`（`id`、`title`、`body`、`commitMessage`、`files`、`executor`、`dispatchNotes`） |
| `TEST_SCHEMA` | `status`（`TESTS_WRITTEN` / `NOT_APPLICABLE` / `BLOCKED` / `NEEDS_CONTEXT`）、`baseSha`、`summary`、`redPhase`（`NOT_APPLICABLE` 时为取舍类别与替代验证）、`testFiles` |
| `TEST_REVIEW_SCHEMA` | `verdict`、`necessary`、`sufficient`、`alignment`、`redValidity` |
| `IMPL_SCHEMA` | `status`、`baseSha`、`summary`、`redPhase`、`greenPhase`、`changedFiles`、`dispatch`（可选，外部实现者 Task 的 Implement 必填） |
| `DISPATCH_SCHEMA` | `role`（`外部实现者` / `独立审查者`）、`runner`、`model`、`fallback`、`gitStateChanged`、`resultFile`、`note` |
| `SPEC_SCHEMA` | `status`、`missing`、`extra`、`designDeviations`、`dataRisks` |
| `QUALITY_SCHEMA` | `verdict`、`critical`、`important`、`minor` |
| `COMMIT_SCHEMA` | `committed`、`sha`、`commitMessage`、`stagedFiles`、`cleanAfter`、`error` |
| `STAGE_REVIEW_SCHEMA` | `verdict`、`coverage`、`integration`、`issues`、`fixTasks` |
| `VERIFY_SCHEMA` | `passed`、`command`、`summary`、`failures` |
| `FINAL_SCHEMA` | `verdict`、`round`、`requirementStatus`、`integrationStatus`、`architectureStatus`、`verificationStatus`、`previousBlockersCheck`、`blockers[]`（`location`、`problem`、`trigger`、`process`）、`suggestions`、`fixTasks`（只针对阻断项）、`dispatch` |
| `MERGE_SCHEMA` | `merged`、`conflict`、`conflictFiles`、`baseHeadBefore`、`baseHeadAfter`、`mergeSha`、`devHead`、`cleanAfter` |

所有子代理都通过 `call(kind, prompt, opts)` 发起，由 `CALL_PHASE` 决定 phase、由 `CFG.efforts` 决定 effort，脚本中不直接调用 `agent()`。每个调用必须传入对应 schema；没有 schema 的调用只允许用于返回短文本的只读步骤（读取 SHA、追加修复 Task 的标题列表）。

## 9. effort 配置

`CFG.efforts` 控制每类调用的 reasoning effort，`model` 不配置，始终继承主 agent。

- 取值顺序：`efforts.calls[kind]` → `efforts.phases[phase]` → 不传 effort（继承主 agent）
- 调用类型与 phase 的对应关系固定在 `CALL_PHASE` 中，不随项目修改
- 外部实现者 Task 仍用 `impl`、最终审查仍用 `finalReview`，effort 作用于发起派发的 Claude 子代理；外部模型的模型与档位按 wf-model-dispatch 挑选，不由 `CFG.efforts` 控制

| Phase | 调用类型 | 默认 effort |
|---|---|---|
| Scout | `preflight`、`readSha` | low |
| Scout | `scout` | medium（calls 覆盖） |
| TestDesign | `test` | high |
| TestReview | `testReview` | high |
| TestFix | `testFix` | high |
| Implement | `impl` | high |
| ImplReview | `spec`、`quality` | high |
| ImplFix | `reviewFix` | high |
| Commit | `commit`、`stageStatus` | low |
| StageRev | `stageReview`、`finalReview` | xhigh |
| StageRev | `append` | medium（calls 覆盖） |
| Verify | `verify` | low |
| Merge | `merge` | low |

`readSha` 在收尾时以 Verify phase 展示，effort 仍按其调用类型取值。

### agent label

label 统一为 `{前缀}: S{stage} T{group}-{task} #{n}`，由 `taskTag` 与 `nth` 生成：

- `T{group}-{task}` 取 Task id 去掉 `Task ` 前缀，修复 Task 为 `T{stage}-修复N`
- `#n` 表示第 n 次修复、复审或阻塞重试，首次执行不带 `#`
- 不针对单个 Task 的调用只保留 `S{stage}`；收尾修复用 `S{stage} final`，最终验证与最终审查用 `final`

| Phase | 前缀 | 示例 |
|---|---|---|
| Scout | `Scout` | `Scout: preflight`、`Scout: S2`、`Scout: S2 #1`（追加修复后重扫） |
| TestDesign | `Test` | `Test: S2 T3-2`、`Test: S2 T3-2 #1`（阻塞重试） |
| TestReview | `TestRev` | `TestRev: S2 T3-2`、`TestRev: S2 T3-2 #1`（复审） |
| TestFix | `TestFix` | `TestFix: S2 T3-2 #1` |
| Implement | `Impl` | `Impl: S2 T3-2` |
| ImplReview | `Spec`、`Quality` | `Spec: S2 T3-2`、`Quality: S2 T3-2 #1` |
| ImplFix | `ImplFix` | `ImplFix: S2 T3-2 #1` |
| Commit | `Commit` | `Commit: S2 T3-2`、`Commit: S2`（Stage 状态 amend） |
| StageRev | `StageRev` | `StageRev: S2`、`StageRev: S2 #1`、`StageRev: S2 append #1`、`StageRev: S2 final #1`（收尾复审，三类收尾修复连续编号）、`StageRev: final`、`StageRev: final #1`（最终审查第二轮） |
| Verify | `Verify` | `Verify: S2`、`Verify: S2 #1`、`Verify: final #1` |
| Merge | `Merge` | `Merge: S2` |

## 10. 恢复与重跑

- 中断后优先用 `resumeFromRunId` 复用未变化的调用，避免重复实现已提交的 Task
- 恢复前先确认工作区状态与 HEAD，已提交的 Task 不会因为重跑而重复提交
- 计划进度清单是唯一可信的完成标记，历史报告不构成完成证据
- 改动脚本后不得沿用旧 runId 声称原结果
- `CFG.dispatchDir` 下的提示与结果文件不入库，重跑时不需要清理；它们可作为中断前派发经过的证据

中断发生在 Task 提交之前（TestDesign 到 ImplReview 之间）时，工作区会残留该 Task 未提交的测试或实现，重跑时 preflight 会因工作区不干净而停止。处理步骤：

1. 用 `git status --short` 与 `git diff` 列出残留改动，对照 `blocked.task` 与计划确认属于哪个 Task；外部实现者 Task 中断时，同时检查外部进程是否已结束，再读取 `CFG.dispatchDir` 下对应的结果文件
2. 把残留文件、所属 Task、是否已有红阶段或绿阶段证据报告给用户
3. 由用户决定：保留改动并手动完成该 Task 的提交后重跑，或由用户自行丢弃改动后重跑；不得自动执行 `git stash`、`git reset`、`git clean`、`git restore`
4. 中断发生在 Stage 状态 amend 或合并阶段时，先确认 `y` 的 HEAD、`x` 的 HEAD 与索引执行状态，再决定从哪个 Stage 重跑

## 11. 生成前自查

生成脚本后逐项确认：

1. `meta` 是纯字面量，phases 十一项且顺序正确
2. `CFG` 中的路径、分支、验证命令都来自实际文件，没有占位符残留
3. `CALL_PHASE` 中的 phase 值都在 `meta.phases` 中存在，除 `call` 内部外没有直接调用 `agent()`
4. `parallel` 只出现在 ImplReview phase 的规格与质量审查，没有 `pipeline` / `isolation`
5. 每个审查循环都有轮次上限与超限返回值；TestReview 通过才进入 Implement（`NOT_APPLICABLE` 也要经过 TestReview），ImplReview 循环两个审查都通过才返回成功，minor 不触发修复
6. 每条停止路径都写入 `blocked` 并 `break`
7. Git 写操作只出现在 `Commit` 与 `Merge` phase 的提示中
8. 测试编写者、测试审查者、实现者与审查者的提示包含禁止 Git 写操作的约束；测试编写者与测试修复者禁止改生产代码，实现者禁止删改测试；外部派发提示同样写明 Git 限制与不得改测试
9. 测试编写、测试审查与测试修复的提示都包含 `TEST_POLICY`，内容与 wf-test-driven-development 技能的“测试取舍”一致
10. 最终验证与最终审查只在配置的最后一个 Stage 执行，位于状态 amend 与合并之前，验证通过后才审查；收尾修复后先复审再重新验证；最终验证失败与收尾复审共享 `finalRepairs`，最终审查轮次由 `finalReviewRounds` 单独限制，第二轮后仍有阻断项时停止且不合并
11. Stage 验证失败不直接停止，只作为 Stage 审查的输入
12. 脚本没有使用 `Date.now()`、`Math.random()` 或其它不可恢复的调用
13. `CFG.efforts` 的键都是 `meta.phases` 中的 phase 或 `CALL_PHASE` 中的调用类型，没有配置 `model`
14. 修复提示（`testFixPrompt`、`fixPrompt`）都带原 Task 完整说明、本轮审查意见与上一轮报告三项材料
15. 外部模型只出现在 `implExternalPrompt` 与 `finalPrompt` 中，且只通过 `CFG.dispatchScript` 调用；脚本与 CFG 中没有任何模型 ID；`CFG.dispatchScript`、`CFG.dispatchSkill` 指向实际存在的文件
16. Scout 按 `**执行者：**` 整体匹配解析执行者，追加修复 Task 的提示写入 `**执行者：** 主代理/Claude 子代理`
17. 所有干净检查都使用 `--untracked-files=all` 并豁免 `.claude/` 与 `CFG.dispatchDir`
