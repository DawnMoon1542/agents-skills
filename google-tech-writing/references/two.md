# Technical Writing Two — 规则精编

进阶内容，聚焦文档级组织、自我修订、插图、示例代码、LLM 协作。单元顺序与官方课程一致。

## 1. Self-editing（自我修订）

### 采用 style guide
- 大型项目直接采用或自写 style guide，Google 项目多遵循 Google Developer Documentation Style Guide。
- 小项目用 highlights 就够。
- 常用规则：用主动语态、顺序步骤用 numbered list、其余用 bulleted list、第二人称 you（不是 we）、条件放在指令之前、代码相关文本用 code font。

### 像受众一样思考
- 退一步从受众视角读稿子，确认目的清晰，为陌生术语补定义。
- 可以勾勒 persona：角色 + 目标 + 对知识和经验的假设。
- 告诉受众你做了什么假设，并给补充阅读链接。
- 过度依赖一两个 persona 会让文档过窄，脱离多数读者。

### 朗读
朗读听出别扭措辞、过长句子、不自然的地方。或用 screen reader 朗读。

### 放一段时间再回来看
写完一稿放一两个小时，带着新鲜眼光重读，几乎总能发现问题。

### 换上下文
打印纸质稿、或复制到新文档换字体字号颜色，换个媒介帮你发现可改进处。

### 找 peer editor
像代码 review 一样找编辑。编辑不必是领域专家，但必须熟悉你遵循的 style guide。

## 2. Organizing large documents（组织大型文档）

### 单文档 vs 文档集
- how-to、introductory overview、conceptual guide 面向新手时更适合短文档，读者要的是快速概览。
- in-depth tutorial、best practice guide、command-line reference 面向有经验读者时适合长文档。
- 教程靠叙事串起任务，可长；但大教程也可拆小。
- 很多长文档不是用来通读的，reference 页是给用户检索命令/flag 用的。

### 先写大纲
- 大纲是文档的叙事。没有标准做法，但：
- 让读者执行任务前先解释为什么要做。
- 大纲每步限定为一个概念或一个任务。
- 信息在最相关处引入；项目历史这类背景放文档末尾用链接带过。
- 概念说明与实际操作交替，更吸引人。
- 动笔前把大纲发给协作者 review。

### 文档引言
引言包含：文档覆盖什么、期望读者有什么前置知识、文档不覆盖什么。别试图在引言里覆盖一切。

### 任务导向标题
标题描述读者正在做的任务，避免依赖陌生术语或工具。与其用「Running the carambola command」，不如用「Creating the site」。

### 每个标题下有引导文字
二级标题下不要立刻接三级标题，加一两句 context 帮读者定位。

### 渐进披露
- 新术语和概念尽量靠近依赖它们的指令引入。
- 拆开大段文字，插入表格、图、列表、标题。
- 拆开长步骤序列，重组为子任务。
- 从简单示例开始，逐步加难度。

## 3. Illustrating（插图）

### 先写图注再画图
图注应：简短（通常几个词）、说明 takeaway（看完这幅图读者该记住什么）、聚焦注意力。图注按惯例放在图下方。

### 控制单图信息量
- 单图不超过一段话的信息量；或单图不需要超过五个 bullet 来解释。
- 复杂系统拆成 subsystem，先画 big picture，再分别画每个 subsystem。

### 聚焦读者注意力
- 复杂截图用视觉线索（红圈、箭头）标出相关部分。
- callout 比长段落描述更有效，直接把读者眼睛带到要点。

### 插图要反复重画
修订时自问：能否简化？是否拆成多图？图中文字可读吗、对比度够吗？takeaway 是什么？
参考伦敦地铁图演变：删掉无关信息、放弃比例尺、只保留「从 A 到 B」这个读者真正关心的点。

### 无障碍与色彩
- 颜色不要喧宾夺主，避免只靠颜色传达信息。
- 保证足够对比度，照顾低视力与色盲读者。

## 4. Sample code（示例代码）

好的示例代码：correct、concise、快速理解、易复用、副作用最小。

### Correct（正确）
- 能编译、能完成声称的任务、尽量 production-ready（无安全漏洞）、遵循语言惯例。
- 示例代码是教用户「怎么写你产品」的最佳实践，有多个写法时选团队认定的最佳写法。
- 始终测试示例代码，系统变化后代码会坏，要像维护普通代码一样维护。
- 谨慎用 unit test 当示例：unit test 的目标是测试，示例程序的目标是教育。snippet 通常测试不严格，文档易随 snippet 腐化。

### Concise（简洁）
只保留必要部分。学 `malloc` 给简短 snippet，不给整个 Linux 源码树。但永远正确优先于简洁，不用坏实践来缩短代码。

### Understandable（易懂）
- 用描述性的类名、方法名、变量名。
- 避免难以解读的编程技巧，避免深嵌套。
- 可选：用粗体/颜色强调代码关键段，但克制使用，全标等于没标。

### Commented（注释）
- 注释短，但清晰优先于简短。
- 不注释显而易见处；但专家眼里明显的，新手未必明显。
- 把注释精力放在非直觉的部分。
- 读者很有经验时，不解释 what，解释 why。
- 描述放在代码注释里还是正文里？读者复制粘贴会带走代码内注释，所以属于粘贴后代码的部分放进注释；冗长或棘手的概念放代码前面正文。

### Reusable（可复用）
给出运行所需的依赖和 setup，代码可扩展可定制，考虑被集成进其他程序后的副作用。

### example 与 anti-example
不仅展示该怎么做，有时也展示不该怎么做。如 bash 赋值两侧不能有空格，同时给出正例和反例。

### Sequenced（复杂度分档）
示例集覆盖从简单到复杂的范围。新手从 Hello World 开始，逐步进阶。不要急着跳到复杂示例，跳过新手需要的简单和中级示例。

## 5. Using LLMs（用 LLM 协作）

### 总原则
- LLM 能帮写首稿、修订、格式化、摘要，但粗心使用会注入错误。
- 响应可能含错误，始终仔细检查事实错误和「感觉不对」的地方。

### 生成首稿的 prompt 要素
1. **角色**：告诉 LLM 扮演谁（expert technical writer / patient senior engineer / CS professor）。
2. **目标受众**：指定受众，比 `Describe the app` 更有效的是 `Describe the app to new hires responsible for maintaining it`。
3. **文档类型**：FAQ / email / 某章某节，而非模糊的「Generate a document」。长文档拆成章节分别生成。
4. **文档目标**：告诉 LLM 读者要用这些信息做什么（`After reading the FAQ, readers should be able to debug common problems themselves`）。
5. **风格**：指定格式或顺序；可附上范文让其模仿，或指定 style guide。
6. **约束**：限制只用 prompt 提供的资料，减少 hallucination。
7. **上下文**：附上源码、文档、会议记录等，让 LLM 基于事实写作。注意 LLM 会把附件内容当事实，可能把 bug 当 feature。
8. **迭代**：首版 prompt 很少一次完美，多轮调整。响应很好但不够完美时，直接自己编辑往往比无限调 prompt 高效。

### 修订文档的 prompt
- 先修组织再修语法风格。
- **重组**：给足上下文（文档主题、受众、目的），模糊 prompt `Reorganize the attached course` 不如具体 prompt 有效。
- **校对**：`Find grammatical, punctuation, and spelling issues in the attached passage.`
- **风格**：`Identify any passive voice`，进一步 `Replace passive voice with active voice`，或 `How does the attached document deviate from Google's Technical Writing One principles?`
- **逻辑**：给角色，让 LLM 找逻辑漏洞或事实错误。

### 格式化文档
提供待转换文档、目标格式、格式要求。`Convert the attached Word document to Markdown, making all headings level 2 or 3.` 也可要求对齐某 style guide。

### 摘要文档
摘要 prompt 要指定：风格、目标受众、目的、（可选）语气。好的摘要 prompt 可能比生成的摘要还长。可用 few-shot（给范文示例）统一风格。

### 反思
用 LLM 写首稿会失去写作过程本身的价值——写作是整理思想的过程。清晰的技术写作是清晰技术思考的副产品。
