---
name: wf-subagent-driven-development
description: 由 wf-smart-exec-plan 调用——为每个 Task 分派独立实现者并执行规格、质量、Stage 和最终审查
---

# 子代理驱动开发

每个 Task 使用全新实现者，并依次经过规格审查和代码质量审查。所有 Task 完成后执行 Stage 审查；最后一个 Stage 合并前由独立审查者执行全需求审查。

**开始时声明：** “我正在使用 wf-subagent-driven-development 技能实现并审查计划中的 Task。”

## 职责边界

本技能负责：

- 分派 Task 实现者：按 Task 的执行者字段派 Claude 子代理或外部实现者
- 处理实现者问题和状态
- 规格审查
- 代码质量审查
- Stage 审查
- 全需求最终审查

本技能不负责：

- 创建或切换 Git 分支
- 提交、amend 或合并
- 更新计划和 wf-brainstorming 进度
- 决定 Stage 顺序

这些 Git 和进度操作由 wf-smart-exec-plan 统一控制。

## 核心规则

- 每个 Task 使用全新实现者上下文。
- 实现者不得自行读取整个计划，控制器提供完整 Task 文本。
- 实现者遵循 wf-test-driven-development。
- 实现者不执行 Git 提交和分支操作。
- 先规格审查，后代码质量审查。
- 任一审查发现问题，每轮修复都派一个新的实现者，交给它原 Task 说明、本轮审查意见和上一轮实现者的报告，修复后重新审查；不恢复上一轮实现者。见“修复轮”。
- Task 之间不暂停询问用户。
- 不并行分派会修改同一工作区的实现者。
- 不为中间服务可用性添加兼容代码。

## 单 Task 流程

```dot
digraph task_flow {
    "记录 Task BASE_SHA" [shape=box];
    "执行者？" [shape=diamond];
    "分派实现者" [shape=box];
    "实现者需要上下文？" [shape=diamond];
    "补充上下文并恢复同一实现者" [shape=box];
    "实现者按 TDD 修改并自审" [shape=box];
    "按 wf-model-dispatch 派外部实现者" [shape=box];
    "主代理读完整 diff 并运行测试" [shape=box];
    "规格审查" [shape=box];
    "规格通过？" [shape=diamond];
    "派新实现者修复规格问题" [shape=box];
    "代码质量审查" [shape=box];
    "质量通过？" [shape=diamond];
    "派新实现者修复质量问题" [shape=box];
    "返回 Task 已批准" [shape=doublecircle];

    "记录 Task BASE_SHA" -> "执行者？";
    "执行者？" -> "分派实现者" [label="主代理/Claude 子代理"];
    "执行者？" -> "按 wf-model-dispatch 派外部实现者" [label="外部实现者"];
    "按 wf-model-dispatch 派外部实现者" -> "主代理读完整 diff 并运行测试" [label="交回"];
    "按 wf-model-dispatch 派外部实现者" -> "分派实现者" [label="派发失败，回退"];
    "主代理读完整 diff 并运行测试" -> "规格审查";
    "分派实现者" -> "实现者需要上下文？";
    "实现者需要上下文？" -> "补充上下文并恢复同一实现者" [label="是"];
    "补充上下文并恢复同一实现者" -> "实现者按 TDD 修改并自审";
    "实现者需要上下文？" -> "实现者按 TDD 修改并自审" [label="否"];
    "实现者按 TDD 修改并自审" -> "规格审查";
    "规格审查" -> "规格通过？";
    "规格通过？" -> "派新实现者修复规格问题" [label="否"];
    "派新实现者修复规格问题" -> "规格审查";
    "规格通过？" -> "代码质量审查" [label="是"];
    "代码质量审查" -> "质量通过？";
    "质量通过？" -> "派新实现者修复质量问题" [label="否"];
    "派新实现者修复质量问题" -> "代码质量审查";
    "质量通过？" -> "返回 Task 已批准" [label="是"];
}
```

## 分派实现者

使用 [implementer-prompt.md](./implementer-prompt.md)，提供：

- Task 完整正文
- 当前 Stage 在完整需求中的位置
- 相关设计章节
- CONTEXT 内容
- 依赖 Task 已产生的公共接口
- 工作目录
- 当前 Task 的允许文件范围

不让实现者自行查找计划范围。实现者可以读取完成 Task 所需的代码和调用方。

Task 的 `**执行者：**` 字段为 `主代理/Claude 子代理` 或缺失时，按本节派 Claude 子代理；为 `外部实现者` 时按下一节处理。

## 外部实现者 Task

执行者为 `外部实现者` 时，主代理按 [wf-model-dispatch](../wf-model-dispatch/SKILL.md)“外部实现者”一节挑选模型，以 `write` 模式派发。派发说明取自 Task 的“外部派发说明”，并附上 Task 完整正文以及 implementer-prompt.md 中的验收范围、实现要求、Git 限制、停止条件和返回格式；修复轮再附上“修复轮”一节的三项材料。外部实现者返回 NEEDS_CONTEXT 或 BLOCKED 时无法恢复同一会话，补齐派发说明后重新派发。

交回后：

1. 主代理读取相对 Task BASE_SHA 的完整 diff 和新增未跟踪文件。
2. 主代理自己运行 Task 规定的测试和静态检查，以自己的运行结果为准；外部实现者报告的红阶段和测试结果只作参考。
3. 照常进入规格审查与代码质量审查，审查输入中的“实现者报告”使用外部实现者的报告并附上主代理的测试结果。

调用失败、结果缺失或退出码异常时按 wf-model-dispatch 处理；回退为 Claude 子代理时改按“分派实现者”一节派发。

## 实现者状态

### DONE

实现和自审完成，进入规格审查。

### DONE_WITH_CONCERNS

先检查顾虑：

- 正确性、范围或数据安全顾虑必须先处理。
- 明确属于后续 Task 的集成状态不阻止当前 Task 审查。
- 单纯缺少中间兼容层不是顾虑。

### NEEDS_CONTEXT

提供缺失的设计、代码或依赖信息后恢复同一实现者。这与修复轮不同：NEEDS_CONTEXT 和 BLOCKED 时实现者尚未交回可审查的实现，恢复它可以保留已有的探索；修复轮是在审查否定了已交回的实现之后，派新的实现者。

### BLOCKED

判断原因：

1. 上下文不足：补充上下文。
2. 推理能力不足：使用更强模型。
3. Task 过大：依据既有设计拆成修复 Task，不新增设计。
4. 计划缺口：停止并交回 wf-writing-plans。
5. 设计缺口：停止并交回 wf-grill-with-docs。

不得在没有变化的情况下重复分派。

## 规格审查

使用 [spec-reviewer-prompt.md](./spec-reviewer-prompt.md)。审查当前工作区相对 Task BASE_SHA 的实际变更。

规格审查验证：

- 当前 Task 要求是否全部实现
- 是否有计划外功能
- 是否误解最终设计
- 是否添加纯开发过渡兼容代码
- 当前 Task 遗留内容是否确实属于后续已定义 Task

当前 Task 无法独立部署或服务无法启动不是规格问题。

## 代码质量审查

规格审查通过后使用 [code-quality-reviewer-prompt.md](./code-quality-reviewer-prompt.md)。

审查者读取：

- `git status --short`
- 相对 Task BASE_SHA 的完整差异
- 新增未跟踪文件
- 当前 Task 测试结果

审查通过前不得返回 Task 已批准。

## 修复轮

规格审查或代码质量审查返回 NEEDS_CHANGES 后，每一轮修复都派一个新的实现者，不恢复上一轮的实现者。使用 [implementer-prompt.md](./implementer-prompt.md) 并填写其中“修复轮”一节，交给它：

- 原 Task 完整说明
- 本轮审查意见（审查者返回的原文）
- 上一轮实现者的报告

新实现者在工作区现有改动的基础上修复，完成后回到返回问题的那一层审查。换新代理是为了让修复只依据审查意见和实际代码，不延续上一轮实现者为自己实现所做的判断。

修复轮的执行者按 wf-model-dispatch“外部实现者”一节的适用条件重新判定：该节把修复审查发现列为由主代理或 Claude 子代理完成的工作，因此默认派 Claude 子代理；只有本轮修复内容本身再次满足全部适用条件时，才派外部实现者，并按“外部实现者 Task”一节读取 diff、运行测试。

Task 级审查的分级和轮次不变：问题全部修复、审查返回 APPROVED 后才能继续。

## Stage 审查

当前 Stage 所有 Task 已提交后，使用 [stage-reviewer-prompt.md](./stage-reviewer-prompt.md)。

Stage 审查只验证：

- Stage 设计覆盖
- Task 间接口和数据结构一致性
- 是否遗漏本 Stage 职责
- 是否引入计划外兼容机制
- 是否为后续 Stage 提供约定产物

不要求 Stage 可部署、服务可启动或完整测试通过。

Stage 审查返回 NEEDS_CHANGES 时：

1. 在当前 Stage 计划中追加有明确范围的修复 Task。
2. 修复 Task 进入完整的实现者、规格审查和质量审查循环。
3. wf-smart-exec-plan 将计划更新和修复代码提交为同一个 commit。
4. 重新执行 Stage 审查。

## 最终审查

最后一个 Stage 的 Task 和 Stage 审查完成、完整验证通过后，由独立审查者执行最终审查：按 wf-model-dispatch“独立审查者”一节挑选模型，以 `read` 模式派发，派发说明使用 [final-reviewer-prompt.md](./final-reviewer-prompt.md) 并填全其中的输入。派发失败时按 wf-model-dispatch 回退为 Claude 子代理，使用同一份提示词。

最终审查要求：

- 全部成功标准满足
- 跨 Stage 集成正确
- 最终架构与设计一致
- 旧实现和临时代码已清除
- 完整验证通过
- 服务达到最终可用状态

发现的分级（阻断、建议）与轮次上限（最多两轮）按 wf-model-dispatch“独立审查者”一节执行：

- 没有阻断项：最终审查通过，建议项写入最终报告，不阻止合并。
- 第一轮有阻断项：为阻断项追加修复 Task，执行完整单 Task 审查，重新进行 Stage 审查和完整验证，再进行第二轮最终审查。第二轮只核对上一轮阻断项的修复和本轮改动引入的问题。
- 第二轮后仍有阻断项：停止修复，不合并最后一个 Stage，把剩余阻断项及各自的触发条件交给用户决定。

两级分类与两轮上限只用于最终审查。Task 级规格与质量审查、Stage 审查保持原有分级和“修复后重审直到 APPROVED”的轮次。

## SHA 规则

- 每个 Task 开始前记录当前 HEAD，作为 Task BASE_SHA。
- 规格和质量审查针对 BASE_SHA 与当前工作区的差异。
- 每个 Stage 开始前记录 HEAD，作为 STAGE_BASE_SHA。
- 初始文档提交后记录 IMPLEMENTATION_BASE_SHA。
- 最终审查范围为 IMPLEMENTATION_BASE_SHA 到开发分支最终 HEAD。

## 模型选择

- Claude 子代理（实现者、修复轮实现者、规格审查、质量审查、Stage 审查，以及外部派发失败后的回退）：按任务难度用 Agent 工具的 `model` 参数选择 Claude 档位，该参数只接受档位别名，不接受 `modelPicker.options` 中的网关 ID。清晰且仅涉及少量文件的 Task 用较快的档位；多文件集成和调试 Task 用标准档位；设计判断和 Stage 审查用列表中最强的档位。
- 外部实现者与最终审查的独立审查者：模型的挑选、调用和失败回退按 wf-model-dispatch，本技能不指定模型。

运行环境不支持模型切换时使用默认模型。

## 红线

不得：

- 让实现者提交或切换分支
- 跳过规格或质量审查
- 在规格审查前进行质量审查
- 用实现者自审替代独立审查
- 带着未修复问题进入下一 Task
- 并行修改共享工作区
- 信任实现者报告而不读实际文件
- 修复轮恢复上一轮的实现者
- 用外部实现者的报告代替主代理读取 diff 和运行测试
- 最终审查两轮后仍有阻断项时自行合并
- 因缺少中间兼容层而要求额外实现
- 在最终完整验证失败时批准合并
