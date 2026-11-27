---
name: arena
description: 同一个任务派出 N 个互相独立的候选（默认 3 个，可来自 Claude 子代理或 wf-model-dispatch 中的外部模型）各做一版，按 3-6 条只给评审者看的评分标准逐条打分，选出一份作为基底，再从其余候选中嫁接一两处长处，最后验证并报告。方案、设计、文档等只读产物写到 tmp/arena/<任务>/；写代码的候选必须经 wf-worktree 各自隔离，只改文件，测试由主代理在主仓库用 try 逐个运行。用于一次尝试容易锁定错误形状、存在多种合理做法的非平凡产物。触发于用户说"arena"、"/arena"、"方案比拼"、"多做几版挑最好的"、"让几个模型各写一版再合并"、"竞技场"，或 "arena this"、"throw it in the arena" 等场景。只有一种合理做法的任务，以及 wf-smart-exec-plan、wf-smart-exec-plan-workflow 的执行过程不使用。
---

# 方案比拼

同一个任务交给 N 个候选各自独立完成，默认 N 为 3。主代理按评分标准逐条比较，选出一份作为基底，再从其余候选中各取一两处长处嫁接进去。评分标准只给评审者（主代理与独立审查者），候选只拿到任务本身，也不知道还有其他候选存在。

开始前列出六项待办，每完成一项勾掉一项：定题、分派、试跑与收集、交叉评审、选基底与嫁接、验证与清理。

## 两种产物

| 产物 | 例子 | 候选写到哪里 | 是否用 worktree |
|---|---|---|---|
| 只读产物 | 方案、设计、文档、调研结论 | 当前工作目录的 `tmp/arena/<任务>/candidate-<n>.md` | 不用 |
| 代码 | 实现一个模块、一次重构、一个修复 | 各自的 wf-worktree 路径 | 必须用 |

`<任务>` 是任务的 slug，只用小写字母、数字和连字符，以字母或数字开头（wf-worktree 的要求，只读产物也沿用同一命名）。

下文的 `wf_worktree.py` 指 `~/.agents/skills/wf-worktree/scripts/wf_worktree.py`，用 `uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py <子命令>` 在主仓库根目录运行。`external-agent.sh` 指 wf-model-dispatch 技能的 `scripts/external-agent.sh`。

## 1. 定题

所有候选拿到同一份任务说明，任务说明就是比拼的契约。

1. **写明产物**：每个候选要交出什么，交到哪里。
2. **推导评分标准**：3-6 条针对这个任务、可以逐条打分的标准，例如"不新增对外接口"、"所有入口都覆盖"、"失败路径有明确报错"。写到 `tmp/dispatch/arena-<任务>/rubric.md`。评分标准不写进候选的任务说明。

   评分标准、任务说明、打分表都放在 `tmp/dispatch/arena-<任务>/`，不放在候选写入产物的 `tmp/arena/<任务>/`，免得候选列目录时读到评分标准或其他候选的任务说明。
3. **选定候选来源与数量**：
   - 默认 3 个候选。存在多个明显不同的设计方向时可以增加；纯生成型、不依赖判断的工作可以让同一来源出多份。
   - 来源可以是 Agent 工具派发的 Claude 子代理，也可以是按 wf-model-dispatch"挑选模型"规则选出的外部模型。能用外部模型时，优先混合不同厂商，候选之间的差异更大。用户指定了来源或模型时按用户指定。
   - 不在本技能中写死模型 ID，每次按当前模型列表挑选。
4. **写任务说明**：每个候选一份 `tmp/dispatch/arena-<任务>/prompt-<n>.md`，正文完全相同，只有输出位置那一行不同。任务说明包含：
   - 用户的原话与任务目标
   - 必要背景：相关文件路径、已有约束、已确认的需求边界
   - 输出位置（只读产物的文件路径，或代码候选的 worktree 绝对路径）
   - 交付要求：产物本身，外加一段简短的取舍说明，写明考虑过哪些做法、否决了哪些、为什么
   - 代码候选还要写入下文"代码候选的约束"一节的全部条款

   任务说明中不出现评分标准、其他候选、"比拼"或"评分"等字样，也不写主代理自己的倾向或草稿。
5. **预检**（当前目录是 git 仓库时）：
   - 确认 `tmp/arena/` 与 `tmp/dispatch/` 被 git 忽略：`git check-ignore -q tmp/arena/x` 与 `git check-ignore -q tmp/dispatch/x` 返回 0 即可。不被忽略时，把 `tmp/arena/` 与 `tmp/dispatch/` 两行追加到 `git rev-parse --git-path info/exclude` 输出的文件中。原因：`try` 与 `apply` 要求主仓库连未跟踪文件也没有，而任务说明、候选说明、导出的补丁都写在主仓库的这两个目录下；`external-agent.sh` 只在结果文件位于 `--dir` 所在仓库内时才自动登记排除，`--dir` 指向 worktree 时不会替主仓库登记。
   - 代码候选还要求 `git status --porcelain` 输出为空。`create` 在主仓库有未提交的已跟踪改动时拒绝执行，`try` 与 `apply` 连未跟踪文件也不允许。主仓库不干净时停下来交给用户处理，不执行 `git stash`、`git reset`、`git clean`。

## 2. 分派

在一条消息中同时派出全部候选，外部模型用 Bash 的后台运行方式调用。

### 只读产物

- **Claude 子代理**：用 Agent 工具派发，不传 `isolation` 参数。任务说明写明只写 `tmp/arena/<任务>/candidate-<n>.md` 这一个文件，不修改其他任何文件，取舍说明放在文件末尾的"取舍说明"一节。
- **外部模型**：

  ```bash
  external-agent.sh --runner <claude|codex> --model <ID> --dir <当前工作目录> --mode read \
    --prompt tmp/dispatch/arena-<任务>/prompt-<n>.md --out tmp/arena/<任务>/candidate-<n>.md
  ```

  `read` 模式不能写文件，模型的最终回复就是候选产物，直接写到 `--out`。

### 代码

1. 在主仓库根目录创建 worktree：

   ```bash
   uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py create --task <任务> --count <N> --purpose arena
   ```

   脚本按序号逐行打印每个 worktree 的绝对路径，第 n 行对应 `--index n`。把第 n 个路径写进第 n 份任务说明。不直接运行 `git worktree`。
2. **Claude 子代理**：用 Agent 工具派发，不传 `isolation: "worktree"`。该参数绕过 wf-worktree 的清单，留下的 `.claude/worktrees` 目录还会让 `check --strict` 失败。子代理的工作目录仍是主仓库，任务说明中一律使用 worktree 的绝对路径。子代理在最终回复中交回取舍说明，主代理把它保存为 `tmp/arena/<任务>/candidate-<n>-notes.md`。
3. **外部模型**：用 `edit` 模式，`--dir` 指向该候选的 worktree，任务说明与结果文件放在主仓库中，并用绝对路径传入：

   ```bash
   external-agent.sh --runner <claude|codex> --model <ID> --dir <第 n 个 worktree 路径> --mode edit \
     --prompt <主仓库>/tmp/dispatch/arena-<任务>/prompt-<n>.md --out <主仓库>/tmp/arena/<任务>/candidate-<n>-notes.md
   ```

   `claude` 方式的 `edit` 模式禁用了 Bash；`codex` 方式无法禁用命令执行，只能靠任务说明禁止，违规产物由 `check` 检出。脚本以退出码 3 报告 HEAD 或分支被改动时，该候选作废，按 wf-model-dispatch 的规则查明并恢复。
4. 任务说明和结果文件不放进任何 worktree：放进去的文件会进入该候选的补丁，被忽略的文件则会被 `check` 报告为违规产物。

#### 代码候选的约束

以下条款原样写进每一份代码候选的任务说明，Claude 子代理与外部模型都一样：

- 只读取和修改 `<worktree 绝对路径>` 之内的文件，不修改主仓库或其他任何路径。
- 不运行测试，不启动服务，不安装依赖，不构建，不运行任何依赖 `node_modules`、`.venv` 或构建产物的命令。worktree 中只有已跟踪的文件，这些命令要么失败，要么留下产物。
- 不执行 `git commit`、`git checkout`、`git switch`、`git reset`、`git stash` 等改变 Git 状态的命令，也不创建新的 worktree。
- 无法在不运行代码的前提下确认的地方，写进取舍说明，由主代理在主仓库中验证。

### 掉线与失败

- 外部模型调用失败（退出码 2）时，按 wf-model-dispatch 的回退规则换模型重试，最多换两次，仍失败时改派 Claude 子代理，并在报告中写明。
- 代码候选重派前先运行 `wf_worktree.py list`：该 worktree 显示"无改动"才能交给下一个来源；显示"有改动"时，说明超时或失败的调用已经留下部分修改，重派会建立在别人的半成品上，此时把该候选记为掉线，或把现有改动按原样参与比较，并在报告中写明。
- 候选没有交出产物时，以剩下的候选继续，在报告中记录掉线。有效候选少于 2 个时停止比拼，报告原因。

## 3. 试跑与收集

只读产物没有这一步，直接进入第 4 步。

代码候选全部结束后，主代理在主仓库中逐个处理：

1. 运行 `wf_worktree.py check`（不加 `--strict`）。报告某个 worktree 中出现被忽略的产物，说明该候选违反了约束，记入报告。被忽略的文件不会进入补丁，候选仍可参与比较。
2. 对每个候选运行测试，每条测试命令单独运行一次：

   ```bash
   uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py try --task <任务> --index <n> -- <测试命令>
   ```

   - 测试结果看输出中的 `task=<任务> index=<n> exit=<退出码>` 一行。脚本自身返回 0 只说明试跑完成、主仓库已恢复，不说明测试通过。
   - 脚本返回 2 表示拒绝执行，例如补丁无法应用或主仓库不干净；返回 4 表示主仓库未能恢复，立即停止，手动检查主仓库，不再运行任何 `try` 或 `apply`。
   - 输出中出现"命令在主仓库留下未跟踪文件"时，确认这些文件确实是测试命令生成的，删除后再试跑下一个候选，否则下一次 `try` 会被拒绝。
   - 把每次试跑的输出保存到 `tmp/arena/<任务>/try-<n>-<k>.txt`，`<k>` 是该候选的第几条测试命令。
3. 导出每个候选的补丁：

   ```bash
   uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py export --task <任务> --index <n> --out tmp/arena/<任务>/candidate-<n>.patch
   ```

全部 `try` 完成之前不运行 `apply`：`apply` 会让主仓库带着未提交的改动，之后的 `try` 都会被拒绝。

## 4. 交叉评审

按 wf-model-dispatch"独立审查者"一节的挑选规则选一个与主代理不同厂商的模型，以 `read` 模式、`--dir` 为当前工作目录派发，任务说明写到 `tmp/dispatch/arena-<任务>/review.md`，结果写到 `tmp/dispatch/arena-<任务>/review-result.md`，后台运行。

派发说明包含：

- 任务原文与评分标准
- 各候选的文件路径，只用 `candidate-<n>` 标签，不写候选来自哪个模型或哪种代理
- 代码候选还附上补丁路径与试跑输出路径
- 要求：逐个候选、逐条标准打分，每个分数附依据（`文件:行号` 或补丁中的具体片段）；推荐一个基底并说明理由；为每个非基底候选列出至多两处值得嫁接的长处
- 只读取文件，不修改文件，不运行 `wf_worktree.py`

派发说明不包含主代理的打分或倾向。交叉评审运行期间不运行 `try`，因为试跑会临时改变主仓库的文件内容。

失败时按 wf-model-dispatch 回退。回退到 Claude 子代理时，交叉评审已不跨厂商，在报告中写明"未做跨厂商评审"及失败的模型与错误摘要。

## 5. 选基底与嫁接

### 选基底

1. 在读取交叉评审结果之前，完整读完每个候选：产物或补丁、取舍说明、试跑输出。
2. 逐条按评分标准打分，不凭整体印象，打分表写到 `tmp/dispatch/arena-<任务>/scores.md`。
3. 再读交叉评审结果对比。双方推荐同一个基底即确认；推荐不同时，说明有一方有偏差或评分标准有歧义，回到分歧所在的标准，重读双方依据和候选的取舍说明后再定，并在报告中写明分歧和取舍。
4. 基底选未来维护者最容易扩展、且不破坏既有约束的那一份。两份不分上下时，选边界更清晰、对外接口更小的那一份。代码候选优先选试跑通过的那一份。

### 嫁接

1. 把每个非基底候选再读一遍，找出值得移植的地方，通常每个候选一两处，不是大部分内容。
2. 按基底的结构和命名重写移植的内容，让结果保持一个整体思路，不机械拼贴。
   - 只读产物：写出最终产物，位置按用户指定，未指定时写到 `tmp/arena/<任务>/result.md`。
   - 代码：在主仓库运行 `wf_worktree.py apply --task <任务> --index <基底序号>`，再对照其他候选的 `candidate-<m>.patch`，手工把选中的片段改写进主仓库。不把其他候选的补丁整体应用。
3. 候选收敛到同一种形状时，这是强一致信号：直接采用共识形状，不需要嫁接，在报告中写明。
4. 候选严重发散时，说明定题不充分：回到第 1 步重新定题并重跑，不在分歧之间取平均。代码候选重跑前先 `remove --task <任务> --force`，或换一个新的任务 slug，因为 `create` 拒绝已存在的任务。

## 6. 验证与清理

1. 像验证任何其他产出一样验证合成结果：
   - 只读产物：逐条对照评分标准与任务要求；产物中引用的路径、命令、行号逐一核实。
   - 代码：在主仓库直接运行测试与项目已有的检查，贴出命令与输出。
2. 验证发现比拼遗漏的问题时：某个候选曾经处理过而嫁接时漏掉，回到第 5 步；所有候选都没处理，说明定题有误，回到第 1 步。不掩盖问题。
3. 代码候选清理 worktree：

   ```bash
   uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py remove --task <任务> --force
   uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py check --strict
   ```

   `check --strict` 返回 0 才算完成。返回 1 时处理本次比拼留下的问题后重新检查；列出的问题不是本次比拼产生的，交给用户决定，不自行删除。
4. 合成后的代码留在主仓库工作区，不自动提交，由用户决定是否提交。

## 报告

1. **候选**：每个候选一行，格式为 `candidate-<n>｜来源（Claude 子代理，或外部模型的调用方式与模型，含回退情况）｜总分与各项得分｜主要优点｜主要缺点`。代码候选在这一行注明试跑结果和违规产物。
2. **基底**：选了哪一个，为什么；与交叉评审是否一致，不一致时如何取舍。
3. **嫁接**：每一处嫁接的内容、来源候选和理由；考虑过但没有采纳的长处及原因；收敛或发散的情况。
4. **交叉评审**：所用模型、是否回退、是否跨厂商。
5. **掉线**：掉线的候选和原因。
6. **验证**：运行的命令与结果。
7. **check 结果**：代码候选贴出 `check --strict` 的输出与退出码；只读产物写"未使用 worktree"。

按 wf-model-dispatch 的要求，每次外部派发另记一行：角色、所用模型、是否回退、结果文件路径。

## 不适用

- 只有一种合理做法的任务：直接做，不比拼。
- wf-smart-exec-plan 与 wf-smart-exec-plan-workflow 的执行过程：这两个流程禁止使用 worktree，执行计划时不调用本技能。
- 不需要评分与嫁接、只需取第一个通过者的多份实现：用 wf-dispatching-parallel-agents 的竞速形态。

## 禁止事项

- 直接运行 `git worktree`，或使用 Agent 工具的 `isolation: "worktree"` 参数。
- 让候选在 worktree 中运行测试、启动服务、安装依赖或构建。
- 把评分标准、其他候选的存在或主代理的倾向写进候选的任务说明。
- 没有读完全部候选就选基底，或凭整体印象打分。
- 在严重发散的候选之间取平均。
- 使用系统 `/tmp`；所有中间文件放在当前工作目录的 `tmp/arena/` 与 `tmp/dispatch/` 下。
- 自动提交、推送，或执行 `git stash`、`git reset`、`git clean`。

本技能改编自 Lauren Tan 的 pstack 0.15.48 中的 arena 技能，来源 https://github.com/backnotprop/pstack ，以 MIT 许可证发布，许可证全文见同目录 LICENSE。
