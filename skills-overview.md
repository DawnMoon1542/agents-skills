# Skills 技能总览

本文档介绍 `/Users/dawnmoon/.agents/skills` 下的 51 个技能。`~/.claude/skills` 中的条目都是指向本目录的符号链接，修改技能时只改本目录下的源文件。新增或删除技能后运行 `scripts/link-claude-skills.sh` 补齐缺失的链接；已有目录、指向别处的链接只报告，不覆盖，`--prune` 另外清理指向本仓库的断链。

来自外部仓库、与上游一致的技能以 git submodule 形式放在 `.vendor/<仓库名>/`，顶层保留同名符号链接指向其中的技能目录：agent-browser、answer-me-with-html、design-taste-frontend、guizang-ppt-skill、md2html、modern-web-guidance、node-best-practices、react-best-practices、slidev。`.vendor` 以点开头，pi 递归查找技能时会跳过它，只通过顶层链接加载选定的技能。新设备克隆本仓库后运行 `git submodule update --init` 取回这些目录；更新某个上游时在 `.vendor/<仓库名>` 中切换到新提交，再在本仓库提交新的版本号。

## 一、研发流程（dev-flow、13 个 wf-* 与 arena，共 15 个）

### 统一入口 dev-flow

输入 `/dev-flow` 后，先用一轮澄清对齐目标并判断改动大小，再按大小进入两条流程之一。dev-flow 只由用户显式调用。

```text
需求澄清：goal-restate，按需加 reframe、sharpen，一轮确认，判断大小
├─ 小改动：只涉及一个模块，不改数据结构与对外接口，不加依赖，一两个 commit 完成
│   blast-radius 动手前模式 → 讨论实现方式 → html-demo 演示（可选）
│   → 在当前分支实现 → 子代理审查 → 决策简报：提交与推送
└─ 大改动：
    wf-brainstorming → wf-grill-with-docs → wf-writing-plans
    → 决策简报：开发分支、执行方式、Git 操作授权
    → wf-smart-exec-plan 或 wf-smart-exec-plan-workflow
    → branch-brief → 决策简报：推送与分支处理
```

决策简报用 ketchup 的决策简报模式撰写：本次修改的功能、设计要点、每个待批准的决定及推荐、理由、可能出的问题，以及批准后要执行的具体操作；设计复杂时用 answer-me-with-html 附一页图示。流程产出的全部文字遵循 google-tech-writing 中与语言无关的规则，中文以全局系统提示的语言风格为准。

### 主流程

```text
wf-brainstorming
→ wf-grill-with-docs：依次完成全部 Stage 设计
→ wf-writing-plans：依次生成全部 Stage 计划
→ wf-smart-exec-plan：一次连续执行全部 Stage
   ├── wf-executing-plans
   ├── wf-test-driven-development
   └── wf-subagent-driven-development
```

执行阶段有两条可选做法，同一份计划只能用其中一条：

```text
wf-smart-exec-plan            主代理逐 Task 分派与判断，适合需要频繁干预
wf-smart-exec-plan-workflow   生成固定格式 workflow 脚本，由脚本编排全部 Stage
```

交付前核查：

```text
branch-brief  →  branch-review  →  audit-and-grill
交接说明         目的与质量判定     单条声明的一致性核对
                      │
                      └── blast-radius：单个改动的影响面与安全依据
```

### 并行与多候选

```text
wf-dispatching-parallel-agents   分片：各管一批不重叠的文件
                                 竞速：多份独立结果按事先声明的规则择优
arena                            同一任务多个候选，按评分标准选基底再嫁接
wf-worktree                      写代码的竞速与 arena 候选各自隔离的工作目录
```

worktree 只能通过 wf-worktree 的脚本使用，位置固定为仓库同级的 `<仓库目录名>-worktree/<分支名>`，分支名为 `wt-<任务>-<序号>`。worktree 内只允许修改文件；测试、启动服务、安装依赖和构建都在主仓库通过 `try` 进行。直接运行 `git worktree` 已被 Claude Code 与 codex 的权限规则禁止。

### 多模型分工

主代理负责理解需求、拆解、验收和汇报，三类工作可以交给其他模型，规则统一写在 `wf-model-dispatch`：

| 角色 | 使用位置 | 调用模式 |
|---|---|---|
| 独立方案者 | wf-brainstorming 遇到大方案时、wf-grill-with-docs 的重大设计决策 | 只读 |
| 外部实现者 | 计划中执行者标为“外部实现者”的 Task：接口已确定、与界面无关的独立模块 | 可写，不能提交；在 worktree 中为只改文件的 edit 模式 |
| 独立审查者 | 合并或交付前的最终审查，分阻断与建议两级，最多两轮 | 只读 |

技能中不为任何角色指定固定模型，每次派发时从 `~/.claude/settings.json` 的 `modelPicker` 与 codex 模型目录中挑选；调用失败时换模型重试，仍失败则回退为 Claude 子代理。

### Stage 语义

Stage 用于控制设计和计划文档规模、表达实现依赖顺序、形成 Git 合并检查点，不表示可部署版本。Task 和 Stage 的拆分不考虑开发期间如何保持服务正常运行，也不为中间状态增加兼容层、双轨接口、临时 Schema 或分批切换机制。

全部 Stage 在一次 brainstorming 中确认，随后依次完成全部 grill 和全部 plan，再连续执行。Stage 之间不重新讨论需求，也不暂停选择执行方式。

### Git 规则

wf-smart-exec-plan 设启动分支为 `x`，按实际开发内容创建分支 `y`：

- 当前需求尚未提交的 brainstorming、grill、plan、CONTEXT 和 ADR 在 `y` 上形成一个文档 commit。
- 每个 Task 在 `y` 上形成一个包含代码、测试和计划进度的 commit。
- 单个 Stage 的 Task commit 超过 15 个时，先向用户展示 git-smart-squash dry-run 并取得同意，再压缩为一个 commit。wf-smart-exec-plan 在合并该 Stage 前压缩；wf-smart-exec-plan-workflow 在脚本结束后按 Stage 处理。
- Stage 执行状态 amend 到该 Stage 的最后一个 commit。
- wf-smart-exec-plan 在每个 Stage 完成后以 `--no-ff` 合并到 `x`。wf-smart-exec-plan-workflow 的脚本不压缩、不合并；全部 Stage 与最终审查通过后，由调用方从最后一个 Stage 向前完成压缩，按最终 commit 数反推各 Stage 的边界，再依次以 `--no-ff` 合并到 `x`。
- 最后一个 Stage 合并前执行完整验证和最终审查。
- 全部完成后保留 `y`，不自动 push 或删除分支。
- 执行过程中不使用 `git worktree`。

### 验证边界

- Task：必须有测试的行为先写失败测试再实现；其余运行计划写明的替代验证。
- Stage：设计覆盖、Task 集成和后续契约。
- 全部 Stage：完整构建、类型检查、lint、单元测试、集成测试和最终审查。

中间 Task 或 Stage 可以暂时无法构建、启动或部署；最终状态必须满足完整需求和全部验证。

### 技能清单

| 技能 | 职责 |
|---|---|
| `dev-flow` | 统一入口：一轮澄清、判断大小，分流到小改动或大改动流程，每个决策点给出决策简报 |
| `wf-brainstorming` | 一次确认完整需求、方向和全部 Stage；前置澄清已完成时走快速通道；大方案时取得独立方案并合并；能靠实验决定的分歧做原型对比 |
| `wf-grill-with-docs` | 依次对质全部 Stage，设计最终系统状态，维护 CONTEXT 与 ADR；接口两种形状比选，自审并发、幂等与建模信号 |
| `wf-writing-plans` | 依次生成全部 Stage 的实现计划，Task 写明执行者 |
| `wf-smart-exec-plan` | 管理开发分支、Task commit 和 Stage `--no-ff` 合并 |
| `wf-smart-exec-plan-workflow` | 把执行流程固化为 workflow 脚本，审查计划后由脚本连续执行全部 Stage；脚本不压缩、不合并，结束后由调用方处理 |
| `wf-executing-plans` | 解析计划并按 Stage、Task Group、Task、Step 推进 |
| `wf-test-driven-development` | 决定哪些行为值得测试；红—绿—重构；两次改动检验；重构前锁定行为 |
| `wf-subagent-driven-development` | 分派实现者，执行 Task、Stage 和最终审查；每轮修复派新的实现者 |
| `wf-code-review` | 通用代码审查与审查反馈处理，含 bot 评论核对与对抗模式 |
| `wf-systematic-debugging` | 四阶段定位根本原因；两次同前提修复失败即检验前提；运行产物取证 |
| `wf-dispatching-parallel-agents` | 分片或竞速分派独立任务，PASS / ISSUES / BLOCKED 报告，缺口不算通过 |
| `wf-model-dispatch` | 独立方案者、外部实现者、独立审查者三种角色的挑选、调用、合并与回退 |
| `wf-worktree` | 受管 worktree 的创建、导出、主仓库试测、应用、删除与残留检查 |
| `arena` | 同一任务派多个独立候选，按评分标准选基底并嫁接其他候选的优点 |

流程图统一使用 Graphviz dot 语法。

## 二、交付核查（4 个）

| 技能 | 职责 |
|---|---|
| `branch-brief` | 生成可交给他人的分支简报：diff 规模、按主题归类的更新、breaking change、迁移与配置变化、人工验证清单；可输出 40 行以内的 PR 描述 |
| `branch-review` | 从目的完成度与代码质量两个视角判定分支；只有非作者的验证结果算通过证据；定义有条件合并，检查读者负担，判断标注实测、推断或猜测，集成检查用五级置信阶梯 |
| `blast-radius` | 找出改动在 diff 之外可能破坏的地方，分动手前与改动后两种模式；证明改动安全所依赖的事实，停在第 1、2 级写“未证明” |
| `audit-and-grill` | 把文档声明拆成原子条目逐条对照实现，再由独立复核者尝试推翻结论 |

## 三、经验沉淀、性能与质量（4 个）

| 技能 | 职责 |
|---|---|
| `reflect` | 从当前会话提炼长期有效的经验，用户批准后写入对应技能源文件 |
| `correct` | 把反复出现的错误改成检查或结构约束，并证明检查能拦住真实的历史错误 |
| `benchmark-checklist` | 报告或依据性能数字行动前的七问检查与报告格式 |
| `perf-investigation` | 性能问题排查与单一指标的迭代优化，冻结测量方式、一次只改一处 |

## 四、需求、上下文与协作（8 个）

| 技能 | 职责 |
|---|---|
| `sharpen` | 动手前回答四个问题，把需求描述加深，交用户确认 |
| `reframe` | 用户说不清要做什么时，列出候选问题与专业术语，帮用户选定问题 |
| `why` | 从提交、PR 讨论与后续改动中追溯代码当初为什么这样写 |
| `session-handoff` | 会话之间暂停与续作：写续作笔记，接手时抽查继承来的完成声明 |
| `goal-restate` | 用模型自己的话复述用户目标，暴露假设、歧义与成功标准；用户触发或由 dev-flow 调用 |
| `ketchup` | 进度补报与决策简报：列出每个待决事项的推荐、依据、可能的问题，以及批准后的操作 |
| `bro` | 用户读不懂上一条回复时，改写成无行话的书面中文 |
| `overnight` | 夜间推进与睡醒复盘：按目标持续工作，在授权范围内修改与提交，维护进度与待决清单；醒来核对提交、测试与报告 |

## 五、语言与框架（3 个）

| 技能 | 职责 |
|---|---|
| `react-best-practices` | React 与 Next.js 性能优化规则 |
| `node-best-practices` | Node.js 与原生 TypeScript 类型剥离、异步、错误处理、测试与性能 |
| `modern-web-guidance` | HTML、CSS 与客户端 JS 的现代 Web 实践检索 |

## 六、设计与前端（4 个）

| 技能 | 职责 |
|---|---|
| `design-taste-frontend` | 前端界面的设计规则与组件架构约束 |
| `frontend-ui-design-morandi-color-scheme` | 低饱和莫兰迪配色方案 |
| `ai-ui-polish` | 用短提示分步打磨界面：三版构图、自查复审、扩屏与克制动效 |
| `html-demo` | 正式实现前交付可交互的单文件 HTML 演示，复刻页面或流程，使用 mock 数据并说明覆盖范围 |

## 七、文档、写作、演示与视觉（6 个）

| 技能 | 职责 |
|---|---|
| `answer-me-with-html` | 把回答做成单页可视化 HTML 讲解或讲解视频 |
| `md2html` | 长篇 Markdown 转为带 Mermaid、步骤卡、提示框与侧栏目录的单页 HTML |
| `google-tech-writing` | Google 技术写作课程规则库：写、审、润色技术文档时逐条对照用词、语态、句子、列表、段落、文档组织等规则 |
| `slidev` | 面向开发者的 Slidev 幻灯片 |
| `guizang-ppt-skill` | 横向翻页单文件 HTML 幻灯片，杂志风与瑞士风两种风格 |
| `html-report` | 把量化、优化前后对比与评审结果做成自行编写的单文件 HTML 报告，图表优先并保留方法、限制与原始数据 |

## 八、工具（4 个）

| 技能 | 职责 |
|---|---|
| `agent-browser` | 浏览器自动化：打开网页、填写表单、截图、网页测试 |
| `yt-dlp-downloader` | 视频、音频与字幕下载 |
| `git-smart-commit` | 分析变更生成结构化 commit message，dry-run 后由用户确认提交 |
| `git-smart-squash` | 把指定范围的 commit squash 为一个并重写 message，dry-run 后确认执行 |

## 九、搜索（search-skills 合集，3 个）

`search-layer`（多源搜索）、`content-extract`（URL 转 Markdown）、`mineru-extract`（MinerU 高保真解析）位于 `search-skills/` 子目录中。Claude Code 只加载 `~/.claude/skills` 下一级目录的技能，这三个技能在 Claude Code 中不会自动出现，需要时按路径读取对应 SKILL.md。

## 来源

| 来源 | 贡献 |
|---|---|
| [obra/superpowers](https://github.com/obra/superpowers) | brainstorming、writing-plans、executing-plans、subagent-driven-development、dispatching-parallel-agents、test-driven-development、code-review、systematic-debugging 的原始来源，经中文翻译、术语统一和结构重构后保留 |
| [backnotprop/pstack](https://github.com/backnotprop/pstack)（MIT） | reflect、correct、benchmark-checklist、bro、ketchup、why、blast-radius、arena、sharpen、reframe、session-handoff、perf-investigation 的改编来源；原型对比、设计自审判据、调试前提检验、根因合法性判断、两次改动检验、重构锁定、并行分片与竞速、bot 评论核对、对抗审查等规则 |
| [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done) | 多 agent 协作系统的参考设计 |
| [multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills) | prompt 工程与 agent 行为设计的实践参考 |

`docs/workflow-ppt/index.html` 是研发流程的演示页。
