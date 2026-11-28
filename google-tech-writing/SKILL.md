---
name: google-tech-writing
description: Google 官方技术写作规则库（Technical Writing One + Two 全量精编）。在写技术文档、review 文档、润色英文技术写作、或让 LLM 按规则改进文档时，逐条对照应用这些可执行规则。规则源自 Google 开发者文档课程，覆盖用词、语态、句子、列表、段落、受众、文档组织、插图、示例代码、LLM 协作等。
---

# Google Technical Writing 规则库

把 Google 官方的 *Technical Writing One* 与 *Technical Writing Two* 两门课程，整理成可逐条执行的写作与编辑规则。每条规则给出判断依据和 before/after 示例，用于写作时自查、review 他人文档时挑错、或构造 prompt 让 LLM 按规则改进文档。

## 触发场景

- 撰写技术文档、设计文档、README、API 说明、教程
- 审查或润色英文技术写作
- 要求 LLM 生成、修订、格式化或总结技术文档（此时同时遵守 Two 的 LLM 单元规则）

## 核心原则（快速自检）

写作或 review 前先过一遍这组最高频的规则，再按需查 references 里的完整条目。

1. **用词一致**：同一概念全程用同一个词，不中途换名。首次出现的缩略词要展开并加粗，全文只用这一种缩写。
2. **主动语态优先**：`actor + verb + target`，绝大多数句子用主动。被动公式是 `be 形式 + 过去分词`，常带 `by`。
3. **动词要具体**：少用 `is/are/occur/happen`，换成能说清动作的动词。
4. **删掉 there is / there are**：把真正的 subject 提到句首。
5. **一句一个意思**：长句拆短，或把句子里的并列项转成列表。
6. **删冗余词**：`at this point in time` → `now`，`determine the location of` → `find`。
7. **列表分类型**：有序用 numbered list，无序用 bulleted list，避免 embedded list（塞在句子里的列表）。
8. **列表项保持平行**：语法、逻辑类别、大小写、标点全部一致；numbered list 项用祈使动词开头。
9. **段落首句点题**：首句确立段落中心，一段只讲一个 topic，回答 what / why / how。
10. **开头写清 scope 与 audience**：文档开头声明覆盖范围、非覆盖范围、目标受众、前置知识，并摘要关键点。
11. **避免诅咒知识**：不假设读者懂你的缩写、内部术语、行话；用简单词，避免习语（`a piece of cake`、`Bob's your uncle`）。
12. **标点**：引列表用冒号；分号连接高度相关的两个完整句；em dash 比逗号停顿更长；括号只放次要内容。

## 编辑流程（Review 他人文档或改自己稿子时）

按 Two 的 Self-editing 单元，建议顺序如下：

1. 先修组织问题（reorganize），再修语法和风格。
2. 站在受众角度读一遍，明确文档目的，为陌生术语补充定义。
3. 朗读全文，听出别扭措辞和过长句子。
4. 放一段时间再回来看，或用换字体/换媒介的方式换上下文。
5. 找一位熟悉 style guide 的 peer editor 提具体意见。

## 中文文本

本规则库以英文写作为主。写中文时只采用与语言无关的规则：术语全文一致、一句只讲一件事、段落首句点明主题、列表各项平行、开头写明范围与读者、删去冗余词、为陌生术语补充定义。与全局系统提示的语言风格冲突时以系统提示为准，例如默认使用连贯的段落而不是把并列内容都改成列表，少用破折号和括号。主动语态、there is / there are、冠词等只适用于英文的条目不用于中文。

## 结构

- `references/one.md` — Technical Writing One 全部规则，按单元组织，每条含示例
- `references/two.md` — Technical Writing Two 全部规则，按单元组织
- `references/checklist.md` — 写作与编辑时的完整对照检查清单

查具体规则时读 references；快速自检时只用上面的核心原则。

## 来源

- Technical Writing One: https://developers.google.com/tech-writing/one
- Technical Writing Two: https://developers.google.com/tech-writing/two
- Google Developer Documentation Style Guide: https://developers.google.com/style
