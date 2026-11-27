export const meta = {
  name: '<WORKFLOW_NAME>',
  description: '<WORKFLOW_DESCRIPTION>',
  whenToUse: '<WHEN_TO_USE>',
  phases: [
    { title: 'Scout', detail: '基线检查，记录 Stage 基线并提取未完成 Task 全文' },
    { title: 'TestDesign', detail: '按测试取舍只写会失败的目标测试，或声明本 Task 无需新增测试' },
    { title: 'TestReview', detail: '审查测试是否值得写、充分、符合 Task 要求，复核不适用声明' },
    { title: 'TestFix', detail: '按测试审查意见补写、修改或删除测试，保持红阶段有效' },
    { title: 'Implement', detail: '在已有失败测试上实现功能使其转绿；外部实现者 Task 由子代理派发并核实，不执行 Git 写操作' },
    { title: 'ImplReview', detail: '规格审查与质量审查并行，两者都通过才提交' },
    { title: 'ImplFix', detail: '每轮新代理按规格与质量审查意见修复实现，不执行 Git 写操作' },
    { title: 'Commit', detail: '更新计划进度并提交当前 Task，Stage 状态 amend' },
    { title: 'StageRev', detail: 'Stage 整体审查与独立审查者最终审查，必要时追加修复 Task' },
    { title: 'Verify', detail: 'Stage 记录性验证与最终全量验证' },
    { title: 'Merge', detail: '按配置 --no-ff 合并回基线分支' },
  ],
}

// wf-smart-exec-plan-workflow 的固定模板。生成时只替换 meta 中的占位符与下方 CFG 配置块，
// 流程编排、schema、审查循环与停止条件保持原样，避免每个项目各自发明流程。
//
// 占位符清单：
//   <WORKFLOW_NAME> <WORKFLOW_DESCRIPTION> <WHEN_TO_USE>
//   <REPO> <INDEX> <CONTEXT> <FULL_VERIFY> <DEV_BRANCH> <BASE_BRANCH>
//   plans / designs 按 Stage 编号补全；没有索引或术语表时置为空字符串，没有设计文件时置为 null
//   dispatchScript / dispatchSkill / dispatchDir 有默认值，wf-model-dispatch 位置不同时改为实际绝对路径

const CFG = {
  repo: '<REPO>',
  index: '<INDEX>',
  context: '<CONTEXT>',
  fullVerify: '<FULL_VERIFY>',
  devBranch: '<DEV_BRANCH>',
  baseBranch: '<BASE_BRANCH>',
  // 开发分支与基线分支同名时无法合并，必须显式置为 false，preflight 会拦截这种配置。
  mergeEnabled: true,
  stages: [1],
  plans: {
    1: '<PLAN_1>',
  },
  designs: {
    1: null,
  },
  limits: {
    reviewRounds: 4,
    stageRepairs: 3,
    finalRepairs: 3, // 收尾阶段最终验证失败与收尾复审两类修复共享该上限；最终审查触发的修复不计入
    finalReviewRounds: 2, // 最终审查轮次上限，与 wf-model-dispatch“独立审查者”一节一致
    implRetries: 1,
  },
  // 外部模型只能由 Claude 子代理在任务内通过 Bash 调用 dispatchScript 使用；
  // 挑选模型、派发说明与失败回退按 dispatchSkill 执行，模板不指定任何模型。
  dispatchScript: '/Users/dawnmoon/.agents/skills/wf-model-dispatch/scripts/external-agent.sh',
  dispatchSkill: '/Users/dawnmoon/.agents/skills/wf-model-dispatch/SKILL.md',
  // 提示文件与结果文件目录（相对仓库根），沿用 wf-model-dispatch 的约定；不入库，所有干净检查都豁免该目录。
  dispatchDir: 'tmp/dispatch',
  // 每类调用的 reasoning effort：calls 按调用类型覆盖 phases 的默认值。
  // 值为 null 或缺省时不传 effort，继承主 agent；model 始终继承主 agent，不在此配置。
  efforts: {
    phases: {
      Scout: 'low',
      TestDesign: 'high',
      TestReview: 'high',
      TestFix: 'high',
      Implement: 'high',
      ImplReview: 'high',
      ImplFix: 'high',
      Commit: 'low',
      StageRev: 'xhigh',
      Verify: 'low',
      Merge: 'low',
    },
    calls: {
      scout: 'medium',
      append: 'medium',
    },
  },
}

// 调用类型 -> phase。effort 先查 calls[kind]，再查 phases[phase]。
const CALL_PHASE = {
  preflight: 'Scout',
  readSha: 'Scout',
  scout: 'Scout',
  test: 'TestDesign',
  testReview: 'TestReview',
  testFix: 'TestFix',
  impl: 'Implement',
  spec: 'ImplReview',
  quality: 'ImplReview',
  reviewFix: 'ImplFix',
  commit: 'Commit',
  stageStatus: 'Commit',
  stageReview: 'StageRev',
  finalReview: 'StageRev',
  append: 'StageRev',
  verify: 'Verify',
  merge: 'Merge',
}

// 所有子代理都经由 call 发起，phase 由调用类型决定，避免 phase 与 effort 各写一遍出现不一致。
// readSha 在 Verify 收尾时也会用到，因此允许显式传 phase 覆盖展示分组，effort 仍按调用类型取值。
const call = (kind, prompt, opts = {}) => {
  const phaseName = opts.phase || CALL_PHASE[kind]
  const efforts = CFG.efforts || {}
  const effort = (efforts.calls || {})[kind] || (efforts.phases || {})[CALL_PHASE[kind]] || null
  const options = { ...opts, phase: phaseName }
  if (effort) options.effort = effort
  return agent(prompt, options)
}

// agent label 统一为 `{前缀}: S{stage} T{group}-{task} #{n}`：前缀标明调用类型，#n 表示第 n 次修复、复审或重试，
// 首次执行不带 #。不针对单个 Task 的调用只保留 S{stage}，全局收尾步骤用 final 代替。
const taskTag = (stage, task) => `S${stage} T${String(task.id).replace(/^Task\s*/, '')}`
const nth = (base, n) => (n ? `${base} #${n}` : base)

const planPath = (stage) => CFG.plans[stage]
const designPath = (stage) => CFG.designs[stage] || null

// 术语表与设计文件可能不存在，统一降级，避免每个 prompt 各写一遍判断。
const contextLine = CFG.context ? `- 术语表：${CFG.context}` : '- 术语表：本项目未提供'
const designLine = (stage) =>
  designPath(stage) ? `- Stage ${stage} 设计：${designPath(stage)}` : `- Stage ${stage} 设计：未提供设计文件，以计划与需求索引为准`

const GIT_BAN =
  '禁止执行任何 Git 写操作：git add、git commit、git amend、git switch、git checkout、git merge、git rebase、git reset、git stash、git clean、git restore。只允许只读命令（git status、git diff、git log、git rev-parse、git show）。提交与分支操作由独立步骤完成。'

const GIT_RULES = '仓库约定：bash 命令不要用 && 串联多条命令；Python 用 uv；前端包管理用 pnpm；禁止 emoji；不写计划外的总结文档。'

// 本地工作流文件与多模型派发的提示、结果文件都不入库。所有判断工作区是否干净的步骤共用这一句，
// 否则第一个外部实现者 Task 之后的提交、状态 amend 与合并都会因这些文件被判为不干净。
// 必须展开未跟踪目录：默认的 git status --short 会把整个未跟踪的 tmp/ 折叠成一行 `?? tmp/`，
// 无法区分其中是派发文件还是其他新文件；不能直接豁免 tmp/。
const LOCAL_DIRS = ['.claude/', `${CFG.dispatchDir.replace(/\/+$/, '')}/`]
const LOCAL_FILES_NOTE = `判断工作区是否干净时使用 git status --short --untracked-files=all，dirtyFiles 列出完整文件路径。${LOCAL_DIRS.map((dir) => `\`${dir}\``).join('、')} 下的本地文件不入库：出现这些路径不算脏，不得 git add，也不计入审查范围。`
const isLocalFile = (file) => LOCAL_DIRS.some((dir) => String(file).replace(/^\?\?\s*/, '').startsWith(dir))

// 执行者字段的两个合法取值。Scout 原样抄录，脚本只把恰好等于外部取值的视为外部实现者，其余一律按 Claude 子代理处理。
const EXECUTOR_EXTERNAL = '外部实现者'
const EXECUTOR_DEFAULT = '主代理/Claude 子代理'
const isExternalTask = (task) => String(task.executor || '').trim() === EXECUTOR_EXTERNAL

// 外部模型调用的共同规则。调用方是 Claude 子代理本身，Workflow 的 agent() 不配置 model。
const DISPATCH_RULES = (mode) => `## 多模型派发规则

- 先读取 ${CFG.dispatchSkill}，按其中“挑选模型”“调用方式”两节执行；本提示没有写到的细节以该文件为准，不自行指定模型。
- 提示文件与结果文件写入 ${CFG.repo}/${CFG.dispatchDir}/，按 \`<角色>-<主题>.md\` 命名，主题取 Stage 与 Task 编号。
- 调用命令（单条命令，不用 && 串联）：bash ${CFG.dispatchScript} --runner <claude|codex> --model <ID> --dir ${CFG.repo} --mode ${mode} --prompt <提示文件> --out <结果文件>
- 外部模型通常需要数分钟：Bash 调用的 timeout 设为 600000 毫秒。脚本自带 540 秒超时，超时后结束外部进程组并以退出码 2 返回，按调用失败处理；退出码 2 之后先用 git status --short 确认工作区再继续。
- 退出码 0 才读取结果文件；退出码 2 按 ${CFG.dispatchSkill} 换列表中另一个符合条件的模型重试，最多换两次；退出码 1 是参数错误，修正参数后重试，不计入换模型次数。
- 模型列表无法读取或没有符合条件的模型时，按派发失败处理并直接回退，dispatch.model 写空字符串，note 写明原因。
- 不绕过该脚本直接调用 claude -p 或 codex exec。
- 被派发的模型看不到本对话，提示文件中写全它需要的输入。`

// 测试编写、测试审查与测试修复共用同一份取舍口径，内容须与 wf-test-driven-development 技能的“测试取舍”一致。
const TEST_POLICY = `## 测试取舍

- 必须有测试：数据迁移与持久化、安全与权限边界、并发与故障恢复、跨组件契约、有分支的业务规则、已发生缺陷的回归。
- 不写测试：文档、规则、提示词的文本；读取源码断言标识符、导入或调用；依赖、配置项、脚本条目是否存在；接口、文件、字段“已删除”；框架或第三方库自身行为；无逻辑透传、纯数据结构、常量；mock 调用次数、内部调用顺序等实现细节；样式与界面文案；与已有测试同一等价类的重复用例。
- 数量：一个目标行为一个测试；边界和异常只在进入不同分支或产生不同结果时各写一个，不为凑齐正常、边界、异常三类补写同类用例。
- 位置：在稳定公共边界测试；已有测试覆盖目标行为时修改已有测试，不新建平行测试；只在后续 Task 之前成立的中间状态不写测试。
- 改变与删除：修改已有行为时先改已有测试的断言；删除行为时删除只验证该行为的旧测试，不写“已删除”测试。
- 命名：测试名与测试文件名描述业务行为，不含 Stage、Task、Phase 或计划编号。`

// Stage 验证只做记录：失败是否阻塞由 Stage 审查归因（后续 Stage 未实现导致的失败不算本 Stage 问题）。
// 只有最终验证必须全绿，失败时先追加修复 Task 再重跑。
const verifyText = (verify) => {
  if (!verify) return '未取得验证结果'
  const head = `命令 ${verify.command}：${verify.passed ? '通过' : '未通过'}。${verify.summary}`
  const failures = verify.failures && verify.failures.length ? `\n失败项：\n${verify.failures.join('\n')}` : ''
  return head + failures
}

const extraContextFor = (stage, prev) =>
  `上一次返回 ${prev.status}：${prev.missingContext || prev.blockingReason}。补充：读 ${designPath(stage) || planPath(stage)} 全文与 ${planPath(stage)} 中相邻 Task 的依赖说明；仍无法判断时返回 BLOCKED 说明需要哪项计划外决策。`

const TASK_LIST_SCHEMA = {
  type: 'object',
  properties: {
    stage: { type: 'number' },
    stageTitle: { type: 'string' },
    headSha: { type: 'string' },
    clean: { type: 'boolean' },
    dirtyFiles: { type: 'array', items: { type: 'string' } },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string' },
          commitMessage: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          // 计划中的 `**执行者：**` 字段原值，缺失时为 EXECUTOR_DEFAULT。
          executor: { type: 'string', enum: [EXECUTOR_DEFAULT, EXECUTOR_EXTERNAL] },
          // `**外部派发说明：**` 块六个列表项原文，非外部实现者或缺失时为空字符串。
          dispatchNotes: { type: 'string' },
        },
        required: ['id', 'title', 'body', 'commitMessage', 'files', 'executor', 'dispatchNotes'],
      },
    },
  },
  required: ['stage', 'stageTitle', 'headSha', 'clean', 'dirtyFiles', 'tasks'],
}

const PREFLIGHT_SCHEMA = {
  type: 'object',
  properties: {
    branch: { type: 'string' },
    headSha: { type: 'string' },
    clean: { type: 'boolean' },
    dirtyFiles: { type: 'array', items: { type: 'string' } },
    branchMatches: { type: 'boolean' },
  },
  required: ['branch', 'headSha', 'clean', 'dirtyFiles', 'branchMatches'],
}

// 一次多模型派发的记录，对应 wf-model-dispatch“报告”一节：角色、所用模型、是否回退、结果文件路径。
// gitStateChanged 只在 write 模式退出码 3 时为 true，脚本据此立即停止，不再补上下文重试。
const DISPATCH_SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', enum: ['外部实现者', '独立审查者'] },
    runner: { type: 'string' },
    model: { type: 'string' },
    fallback: { type: 'boolean' },
    gitStateChanged: { type: 'boolean' },
    resultFile: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['role', 'model', 'fallback', 'gitStateChanged', 'resultFile', 'note'],
}

const IMPL_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['DONE', 'DONE_WITH_CONCERNS', 'BLOCKED', 'NEEDS_CONTEXT'] },
    baseSha: { type: 'string' },
    summary: { type: 'string' },
    redPhase: { type: 'string' },
    greenPhase: { type: 'string' },
    changedFiles: { type: 'array', items: { type: 'string' } },
    blockingReason: { type: 'string' },
    missingContext: { type: 'string' },
    // 只有执行者为外部实现者的 Implement 调用填写；ImplFix 与 Claude 子代理实现不填。
    dispatch: DISPATCH_SCHEMA,
  },
  required: ['status', 'baseSha', 'summary', 'changedFiles'],
}

// 测试编写阶段只产出失败测试，因此没有 greenPhase；changedFiles 换成 testFiles，
// 便于实现阶段与审查阶段区分“谁写的测试”。
// NOT_APPLICABLE 用于不包含必须测试行为的 Task（纯文档、配置、样式、无逻辑代码、删除行为、纯测试整理），
// redPhase 改为写取舍类别与替代验证；该声明同样要经过测试审查，避免把必须测试的行为当成无需测试。
const TEST_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['TESTS_WRITTEN', 'NOT_APPLICABLE', 'BLOCKED', 'NEEDS_CONTEXT'] },
    baseSha: { type: 'string' },
    summary: { type: 'string' },
    redPhase: { type: 'string' },
    testFiles: { type: 'array', items: { type: 'string' } },
    blockingReason: { type: 'string' },
    missingContext: { type: 'string' },
  },
  required: ['status', 'baseSha', 'summary', 'redPhase', 'testFiles'],
}


const TEST_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['APPROVED', 'NEEDS_CHANGES'] },
    necessary: { type: 'array', items: { type: 'string' } },
    sufficient: { type: 'array', items: { type: 'string' } },
    alignment: { type: 'array', items: { type: 'string' } },
    redValidity: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'necessary', 'sufficient', 'alignment', 'redValidity'],
}

const SPEC_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['SPEC_COMPLIANT', 'NEEDS_CHANGES'] },
    missing: { type: 'array', items: { type: 'string' } },
    extra: { type: 'array', items: { type: 'string' } },
    designDeviations: { type: 'array', items: { type: 'string' } },
    dataRisks: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'missing', 'extra', 'designDeviations', 'dataRisks'],
}

const QUALITY_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['APPROVED', 'NEEDS_CHANGES'] },
    critical: { type: 'array', items: { type: 'string' } },
    important: { type: 'array', items: { type: 'string' } },
    minor: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'critical', 'important', 'minor'],
}

const COMMIT_SCHEMA = {
  type: 'object',
  properties: {
    committed: { type: 'boolean' },
    sha: { type: 'string' },
    commitMessage: { type: 'string' },
    stagedFiles: { type: 'array', items: { type: 'string' } },
    cleanAfter: { type: 'boolean' },
    error: { type: 'string' },
  },
  required: ['committed', 'sha', 'stagedFiles', 'cleanAfter'],
}

const STAGE_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['APPROVED', 'NEEDS_CHANGES'] },
    coverage: { type: 'string' },
    integration: { type: 'string' },
    issues: { type: 'array', items: { type: 'string' } },
    fixTasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          commitMessage: { type: 'string' },
        },
        required: ['title', 'body', 'files', 'commitMessage'],
      },
    },
  },
  required: ['verdict', 'coverage', 'integration', 'issues', 'fixTasks'],
}

const VERIFY_SCHEMA = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    command: { type: 'string' },
    summary: { type: 'string' },
    failures: { type: 'array', items: { type: 'string' } },
  },
  required: ['passed', 'command', 'summary', 'failures'],
}

// 最终审查按 wf-model-dispatch 分阻断与建议两级：只有 blockers 决定是否通过，suggestions 只记录、不阻止合并。
// verdict 与 blockers 不一致时以 blockers 为准。
const FINAL_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['APPROVED', 'NEEDS_CHANGES'] },
    round: { type: 'number' },
    requirementStatus: { type: 'string' },
    integrationStatus: { type: 'string' },
    architectureStatus: { type: 'string' },
    verificationStatus: { type: 'string' },
    // 仅第二轮填写：上一轮每个阻断项已修复或未修复及依据。
    previousBlockersCheck: { type: 'string' },
    blockers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          location: { type: 'string' },
          problem: { type: 'string' },
          trigger: { type: 'string' },
          process: { type: 'string' },
        },
        required: ['location', 'problem', 'trigger', 'process'],
      },
    },
    suggestions: { type: 'array', items: { type: 'string' } },
    // 与 Stage 审查同构，只为阻断项给出草案，收尾修复直接按草案追加进最后一个 Stage 的计划。
    fixTasks: STAGE_REVIEW_SCHEMA.properties.fixTasks,
    dispatch: DISPATCH_SCHEMA,
  },
  required: [
    'verdict',
    'round',
    'requirementStatus',
    'integrationStatus',
    'architectureStatus',
    'verificationStatus',
    'blockers',
    'suggestions',
    'dispatch',
  ],
}

// 阻断项是对象，追加修复 Task、复审输入与停止原因都按字符串拼接，统一在这里序列化。
const blockerText = (b) => `${b.location}：${b.problem}（触发条件：${b.trigger}；发生过程：${b.process}）`

const MERGE_SCHEMA = {
  type: 'object',
  properties: {
    merged: { type: 'boolean' },
    conflict: { type: 'boolean' },
    conflictFiles: { type: 'array', items: { type: 'string' } },
    baseHeadBefore: { type: 'string' },
    baseHeadAfter: { type: 'string' },
    mergeSha: { type: 'string' },
    devHead: { type: 'string' },
    cleanAfter: { type: 'boolean' },
    error: { type: 'string' },
  },
  required: ['merged', 'conflict', 'conflictFiles', 'baseHeadBefore', 'baseHeadAfter', 'devHead', 'cleanAfter'],
}

const preflightPrompt = () => `你在执行 wf-smart-exec-plan-workflow 的基线检查。仓库 ${CFG.repo}，工作目录即仓库根。

执行：
1. git rev-parse --abbrev-ref HEAD
2. git rev-parse HEAD
3. git status --short --untracked-files=all

判定：
- branchMatches：当前分支是否为 ${CFG.devBranch}
- clean：是否没有已修改、已暂存与未跟踪文件。${LOCAL_FILES_NOTE}
- dirtyFiles 列出导致不干净的具体路径。

只返回结构化结果，不修改任何文件。`

const readShaPrompt = (ref) => `仓库 ${CFG.repo}：执行 git rev-parse ${ref}，只返回 SHA 文本。不要修改任何文件。`

const scoutPrompt = (stage) => `你是 wf-smart-exec-plan-workflow 的执行侦察步骤。仓库 ${CFG.repo}，工作目录即仓库根。当前应位于分支 ${CFG.devBranch}。

任务：读取 Stage ${stage} 的实现计划，产出当前仍未完成的 Task 列表。

必须读取：
- ${planPath(stage)}（实现计划，含 Task Group 提交信息表与进度清单）
${designLine(stage)}
${CFG.index ? `- ${CFG.index}（需求索引中 Stage ${stage} 的目标与成功标准）` : ''}
${contextLine}

步骤：
1. 执行 git rev-parse HEAD 得到当前 HEAD；执行 git status --short --untracked-files=all 判断工作区是否干净，并在 dirtyFiles 列出脏文件。${LOCAL_FILES_NOTE}
2. 按进度清单顺序找出所有 \`- [ ]\` 未完成 Task，一个也不遗漏。
3. 对每个未完成 Task，从计划正文复制完整 Task 正文（依赖、执行者、文件、外部派发说明、提交信息、全部 Step），不要摘要，不要补充计划里没有的行号或细节。
4. commitMessage 取该 Task 的“提交信息”代码段内容；与 Group 提交信息表冲突时以 Task 自身为准，并在 body 末尾追加一行说明实际采用哪条。
5. files 列出该 Task 允许修改的文件（修改、新增、测试）。
6. executor 取该 Task 正文中以 \`**执行者：**\`（加粗、全角冒号）开头的那一行冒号后的值，只能是“${EXECUTOR_DEFAULT}”或“${EXECUTOR_EXTERNAL}”。必须连同 \`**\` 与全角冒号整体匹配：计划头部的 \`> **执行者须知：**\` 不是该字段。Task 没有该行、或取值不是这两者之一时，executor 写“${EXECUTOR_DEFAULT}”，并在 body 末尾追加一行说明原值。
7. dispatchNotes：executor 为“${EXECUTOR_EXTERNAL}”时，原样复制 \`**外部派发说明：**\` 块下的全部列表项（接口签名、验收标准、测试命令、允许修改的文件、同类位置、可复用）；块缺失时写空字符串。其余 Task 写空字符串。
8. 进度清单与正文 Task 数量或标题不一致时以正文为准，并保留清单原始条目文本，供后续勾选。

输出严格符合 schema。不要修改任何文件。`



const testReviewPrompt = ({ stage, task, testReport }) => `你在审查 ${task.id}：${task.title} 的测试阶段产出（进入实现之前的审查）。仓库 ${CFG.repo}。

## 输入

- Task 摘要：${task.title}
- Task 完整说明：\n${task.body}
${designLine(stage)}
${contextLine}
- 测试编写者报告：status=${testReport.status}；summary=${testReport.summary}；testFiles=${testFilesText(testReport)}
- ${testReport.status === 'NOT_APPLICABLE' ? '不适用理由' : '红阶段记录'}：${testReport.redPhase}
- BASE_SHA：${testReport.baseSha}

## 审查范围

读取 git status --short、git diff ${testReport.baseSha} 与相关测试文件内容，不要信任测试编写者的自述。${LOCAL_FILES_NOTE}

${TEST_POLICY}

## 检查

${testReport.status === 'NOT_APPLICABLE' ? `测试编写者声明本 Task 不需要新增测试。
1. 不适用理由：Task 是否确实不包含必须有测试的行为，声明的取舍类别和替代验证是否成立。
2. 遗漏：Task 包含必须有测试的行为却没有测试时，把需要补写的测试场景写入 sufficient。
3. 旧测试：本 Task 改变或删除的行为对应的旧测试是否已更新或删除；被删除或合并的测试是否只涉及失效行为，没有删掉仍有效的保护。` : `1. 必要性：每个测试是否对应 Task 要求的目标行为且属于必须有测试的类别；是否存在“不写测试”类别的测试、与已有测试同一等价类的重复用例，或测试名含 Stage、Task、计划编号。
2. 充分性：Task 中必须有测试的行为是否都有断言，进入不同分支或产生不同结果的边界与异常是否覆盖，本 Task 改变或删除的行为对应的旧测试是否已更新或删除。测试编写者按测试取舍跳过的计划场景，确认跳过理由成立即可，不要求补写。
3. 一致性：测试调用的接口、字段、命名是否与 Task 描述或设计一致，是否与术语表冲突。
4. 红阶段有效性：失败原因是否为“功能未实现”（导入失败、属性不存在、返回值不符、断言不成立），而不是测试自身的语法错误、拼写错误或环境问题。
5. 断言质量：是否断言真实行为而不是只断言 mock 被调用，期望值是否来自 Task 或设计而不是猜测。`}

问题分别写入 necessary（不值得保留的测试、应删除而未删除的旧测试）、sufficient（遗漏的必须测试场景、不成立的不适用声明、被误删的有效测试）、alignment（与 Task、设计、术语表不一致）、redValidity（红阶段无效或断言质量问题）。只报告会让实现跑偏、让验收失真或留下不值得维护的测试的问题，不报告纯风格意见；四项都为空时 verdict 为 APPROVED。

不要修改文件，不要执行 Git 写操作。输出严格符合 schema。`

// 每轮测试修复都是新代理（每次 call 都新建），因此必须交齐三项材料：原 Task 完整说明、本轮审查意见、上一轮测试报告。
const testFixPrompt = ({ stage, task, issues, prevReport }) => `你在修复 ${task.id}：${task.title} 的测试问题。仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。你是本轮新派的测试修复者，看不到上一轮的对话，只依据下列材料与实际代码修复。

## 本轮测试审查意见

${issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n')}

## 上一轮测试报告

- status：${prevReport.status}
- BASE_SHA：${prevReport.baseSha}
- summary：${prevReport.summary || '无'}
- ${prevReport.status === 'NOT_APPLICABLE' ? '不适用理由' : '红阶段记录'}：${prevReport.redPhase || '未记录'}
- testFiles：${testFilesText(prevReport)}

工作区中已有上一轮未提交的测试改动。先读取 git status --short 与 git diff ${prevReport.baseSha}，在现有改动上修复审查意见指出的问题，不重写整套测试，不回退与审查意见无关的改动。

## Task 完整说明（用于判断修复边界）

${task.body}

${taskContext({ stage, task, extraContext: '' })}

${TEST_POLICY}

只修测试文件，严禁修改生产代码。补写或修改测试后重新运行，确认失败原因是“功能未实现”，把真实输出记入 redPhase，返回 TESTS_WRITTEN。按问题删除或合并测试后，本 Task 不再有新增或修改的测试时，返回 NOT_APPLICABLE，redPhase 写明取舍类别与替代验证，testFiles 返回空数组。

${GIT_BAN}

${GIT_RULES}

返回同样符合 schema：status、baseSha（保持原 BASE_SHA 不变）、summary（列出删除或合并的测试）、redPhase、testFiles（修复后的完整测试文件清单）。`

const taskContext = ({ stage, task, extraContext }) => `## 上下文

${CFG.index ? `- 完整需求索引：${CFG.index}` : ''}
${designLine(stage)}（先读与本 Task 相关章节）
${contextLine}
- 允许修改的文件：${task.files.join('、')}
- 计划文件：${planPath(stage)}（只读，进度由提交步骤更新）
${extraContext ? `- 补充上下文：\n${extraContext}` : ''}`

// TDD 拆成两个独立代理：测试编写者只改测试文件、不碰生产代码；
// 功能实现者只改生产代码、不改测试。这样“红阶段有效”由工作区里的客观事实保证，
// 而不是由写实现的人自己声称。
const testPrompt = ({ stage, task, extraContext }) => `你在为 ${task.id}：${task.title} 编写失败测试（TDD 红阶段）。这是 wf-smart-exec-plan 的一个 Task，仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。

本阶段只写测试，不写功能实现。

## Task 完整说明

${task.body}

${taskContext({ stage, task, extraContext })}

## 开始前检查

1. 先执行 git rev-parse HEAD，把它作为 baseSha 返回。
2. 读取目标文件的导出与公共接口，读取直接调用方，查找已有可复用工具、测试模式，以及已经覆盖目标行为的已有测试。
3. 确认计划描述的文件、函数、字段与实际代码一致。

${TEST_POLICY}

## 要求

1. 调用 wf-test-driven-development 技能，只做红阶段。
2. 按 Task 的测试 Step 和上方测试取舍编写测试：只为必须有测试的行为写，每个测试对应一个不同的分支或结果，断言必须针对真实行为，不要只断言 mock 被调用。计划测试 Step 中属于“不写测试”类别的场景不写，在 summary 中逐条列出跳过的场景和对应类别。
3. 测试要因目标行为缺失而失败，失败原因必须是“功能未实现”（导入失败、属性不存在、返回值不符、断言不成立），不能是测试自身的语法错误、拼写错误或测试环境问题。
4. 运行这些测试，把真实输出记入 redPhase，写清失败的是哪一条断言、为什么这个失败证明目标行为缺失。
5. 只修改测试文件，严禁修改生产代码。需要生产代码配合才能写测试时，按最终接口写出调用，让它自然失败。只验证本 Task 改变或删除的行为的已有测试，即使不在允许修改的文件中，也要同步修改或删除，并在 summary 中逐个列出。
6. 不实现任何功能，不为了让测试通过而加桩代码、条件分支或临时实现。
7. 不要修改计划文件的进度勾选。
8. Task 不包含必须有测试的行为时（例如纯文档、配置、样式、无逻辑代码、删除行为、纯测试整理），不新增测试，返回 NOT_APPLICABLE：redPhase 写明取舍类别和替代验证（计划已写明时沿用），testFiles 返回空数组。不适用声明同样会经过测试审查。

${GIT_BAN}

${GIT_RULES}

## 返回

状态只能是 TESTS_WRITTEN、NOT_APPLICABLE、BLOCKED、NEEDS_CONTEXT。需要计划外架构决策、计划与代码冲突、需要修改允许范围外文件、无法构造正确的失败测试时，返回 BLOCKED 或 NEEDS_CONTEXT 并说明原因，不要猜测。`

const testFilesText = (testReport) =>
  testReport && testReport.testFiles && testReport.testFiles.length ? testReport.testFiles.join('、') : '无（本 Task 不适用测试）'

const implPrompt = ({ stage, task, testReport, extraContext }) => `你在实现 ${task.id}：${task.title}（TDD 绿阶段）。这是 wf-smart-exec-plan 的一个 Task，仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。

${testReport.status === 'NOT_APPLICABLE' ? '测试审查已确认本 Task 不需要新增测试，按 Task 说明实现，并运行 Task 列出的替代验证。' : '失败测试已由前一步写好并已验证为有效红阶段，本阶段让它们通过。'}

## Task 完整说明

${task.body}

## 已有的失败测试

- 测试文件：${testFilesText(testReport)}
- 红阶段记录：${testReport.redPhase || '未记录'}
- 测试编写者摘要：${testReport.summary || '无'}

这些测试即本 Task 的验收标准。不要删除、跳过、弱化或改写它们来迎合实现；确认某条测试与 Task 要求不符时，先说明理由再改，并在 summary 中列出改了哪条、与本 Task 的哪句要求冲突。

${taskContext({ stage, task, extraContext })}

## 开始前检查

1. 执行 git rev-parse HEAD，确认仍等于测试阶段的 baseSha ${testReport.baseSha}，把它作为 baseSha 返回。
2. 读取目标文件的导出与公共接口，读取直接调用方，查找已有可复用工具与测试模式。
3. 确认计划描述的文件、函数、字段与实际代码一致。

## 实现要求

1. 调用 wf-test-driven-development 技能，只做绿阶段与重构：写最小实现让失败测试转绿，转绿后再整理代码。
2. 只实现当前 Task，不实现后续 Task 的职责。
3. 使用设计规定的最终接口与命名，不引入开发期兼容层（新旧接口并存、adapter、双读双写、临时 schema、feature flag 分批切换）。
4. 当前 Task 不是部署边界：完整构建或服务可以暂时不可用，前提是未完成部分明确属于后续已定义 Task。当前 Task 自己新增或修改的测试必须全部通过，数据不得丢失或损坏。
5. 优先修改生产代码让测试通过，不要修改测试。
6. 运行计划中该 Task 列出的验证命令，把真实输出记入 greenPhase。
7. Task 只涉及测试整理时，测试阶段已完成全部改动，不修改生产代码，运行验证后返回 DONE。
8. 自审实际差异后返回。

${GIT_BAN}

${GIT_RULES}

## 返回

状态只能是 DONE、DONE_WITH_CONCERNS、BLOCKED、NEEDS_CONTEXT。需要计划外架构决策、计划与代码冲突、需要修改允许范围外文件时，返回 BLOCKED 或 NEEDS_CONTEXT 并说明原因，不要猜测。`

// 执行者为外部实现者时，Implement phase 仍是一个 Claude 子代理：它按 wf-model-dispatch 挑选模型、
// 以 write 模式调用 dispatchScript，交回后自己读 diff、跑测试并以自己的结果填写报告。
// 外部实现者的报告只作参考，不作为完成证据；红阶段测试仍由 TestDesign 写好，外部实现者不得改动。
const implExternalPrompt = ({ stage, task, testReport, extraContext }) => `你负责 ${task.id}：${task.title} 的实现（TDD 绿阶段），该 Task 的执行者是外部实现者。这是 wf-smart-exec-plan 的一个 Task，仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。

你的职责：把实现派给外部模型，核实它交回的结果，并以你自己的运行结果填写报告。只有派发失败回退时才由你自己实现。

## Task 完整说明

${task.body}

## 外部派发说明（来自计划）

${task.dispatchNotes}

## 已有的失败测试

- 测试文件：${testFilesText(testReport)}
- 红阶段记录：${testReport.redPhase || '未记录'}
- 测试编写者摘要：${testReport.summary || '无'}
${testReport.status === 'NOT_APPLICABLE' ? '- 测试审查已确认本 Task 不需要新增测试，按 Task 说明实现并运行 Task 列出的替代验证。' : ''}

${taskContext({ stage, task, extraContext })}

${DISPATCH_RULES('write')}

## 步骤

1. 执行 git rev-parse HEAD，确认等于测试阶段的 baseSha ${testReport.baseSha}，把它作为 baseSha 返回。记录 git status --short 与 git diff ${testReport.baseSha} --stat，作为派发前快照。
2. 按 ${CFG.dispatchSkill}“挑选模型”与“外部实现者”两节选择模型。
3. 写提示文件 ${CFG.dispatchDir}/implementer-S${stage}-${String(task.id).replace(/^Task\s*/, '')}.md，写全以下内容：Task 完整说明；外部派发说明；已有失败测试的文件清单与红阶段记录，并写明“这些测试即验收标准，不得删除、跳过、弱化或改写”；允许修改的文件；验收范围（任务开头给出的标准就是全部验收标准，不自行追加审查轮次或扩大范围；基线上已存在的问题只在报告中列一行，不顺手修复）；实现要求（只实现当前 Task，使用设计规定的最终接口与命名，不引入开发期兼容层，运行 Task 列出的测试命令）；Git 限制（不执行任何 Git 写操作，不安装依赖，不联网）；停止条件（需要计划外架构决策、计划与代码冲突、需要修改允许范围外文件时停止并说明）；返回格式（状态 DONE / DONE_WITH_CONCERNS / BLOCKED / NEEDS_CONTEXT、改动文件、测试命令与输出、顾虑、基线既有问题）。
4. 以 write 模式调用脚本，结果文件 ${CFG.dispatchDir}/implementer-S${stage}-${String(task.id).replace(/^Task\s*/, '')}-result.md。
5. 按退出码处理：
   - 0：读取结果文件。外部实现者返回 BLOCKED 或 NEEDS_CONTEXT 时，它的会话无法续接；本步骤同样返回 BLOCKED 或 NEEDS_CONTEXT 并转述原因，由后续步骤补齐上下文后重新派发。
   - 2：按派发规则换模型重试，最多换两次。仍然失败时回退：由你自己按 Task 说明实现（只改生产代码让测试转绿，不删改测试，不引入兼容层），dispatch.fallback 为 true，note 写明失败的模型、错误摘要与回退方式。重试与回退前先对照派发前快照检查工作区，失败调用已留下部分改动时在其基础上继续，并在 summary 中写明。
   - 3：外部调用改动了 HEAD 或当前分支。立即停止，不要重试，不要自己实现，不要尝试恢复：用 git log -5 与 git reflog -10 查明改动（这两条是只读命令，本步骤允许执行），dispatch.gitStateChanged 为 true，status 为 BLOCKED，blockingReason 写明调用前后的 HEAD、分支与 reflog 摘要。
6. 交回后核实（回退为自己实现时同样执行）：
   - 读取 git status --short、git diff ${testReport.baseSha} 与新增未跟踪文件的内容，确认只改了允许修改的文件。
   - 对照派发前快照检查测试文件是否被改动；被改动时在 summary 中逐个列出改动的测试与外部实现者给出的理由。
   - 自己运行 Task 规定的测试命令与外部派发说明中的测试命令，把你自己运行的真实输出记入 greenPhase；外部实现者报告的测试结果不得代替。
   - 测试未通过时，status 不得为 DONE：可以在允许范围内自己修正生产代码后重跑，修正内容写入 summary；无法修正时返回 BLOCKED 并附失败输出。
7. 填写 dispatch：role 为“外部实现者”，runner、model 为最后一次实际调用所用的值（回退时 model 写最后一次尝试的模型），fallback、gitStateChanged、resultFile 如实填写，note 写明重试经过与外部报告中的顾虑和基线既有问题。

${GIT_BAN}

${GIT_RULES}

## 返回

状态只能是 DONE、DONE_WITH_CONCERNS、BLOCKED、NEEDS_CONTEXT。summary 写明实际改动与核实结论，changedFiles 以你读到的 git status 为准，dispatch 必须填写。`

// 每轮修复都是新代理（每次 call 都新建），因此必须交齐三项材料：原 Task 完整说明、本轮审查意见、上一轮实现报告。
// 修复轮默认由 Claude 子代理完成：wf-model-dispatch 把修复审查发现列为由主代理或 Claude 子代理完成的工作。
const fixPrompt = ({ task, reviewKind, issues, testReport, prevReport }) => `你在修复 ${task.id}：${task.title} 的${reviewKind}问题。仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。你是本轮新派的修复者，看不到上一轮的对话，只依据下列材料与实际代码修复。审查已发现下列问题，全部修正后重新运行该 Task 的目标测试。

## 本轮审查意见

${issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n')}

## 上一轮实现报告

- status：${prevReport.status}
- BASE_SHA：${prevReport.baseSha}
- summary：${prevReport.summary || '无'}
- greenPhase：${prevReport.greenPhase || '未记录'}
- changedFiles：${(prevReport.changedFiles || []).join('、') || '无'}
${prevReport.dispatch ? `- 首次实现由外部实现者完成：model=${prevReport.dispatch.model}，fallback=${prevReport.dispatch.fallback}，${prevReport.dispatch.note}` : ''}

工作区中已有上一轮未提交的改动。先读取 git status --short 与 git diff ${prevReport.baseSha}，在现有改动上修复本轮审查意见指出的问题，不重做整个 Task，不回退与审查意见无关的改动。

## Task 完整说明（用于判断修复边界）

${task.body}

## 已存在的验收测试

${testFilesText(testReport)}

这些测试是红阶段产物，除非审查问题明确指出测试本身有误，否则不要删改或弱化它们来让审查通过。审查明确指出某个测试属于“不写测试”类别或与已有测试重复时，可以删除它，并在 summary 中列出。

只修上述问题，不扩大到后续 Task，不引入开发期兼容层。计划文件不要改动，进度由提交步骤更新。

${GIT_BAN}

${GIT_RULES}

返回同样符合 schema：status、baseSha（保持原 BASE_SHA 不变）、summary、redPhase、greenPhase、changedFiles。`

const specPrompt = ({ stage, task, baseSha, impl, testReport }) => `你在做 ${task.id}：${task.title} 的规格审查（与代码质量审查并行，只判断规格符合性，不评价代码质量）。仓库 ${CFG.repo}。

## 输入

- Task 完整说明：\n${task.body}
${designLine(stage)}
${CFG.index ? `- 需求索引：${CFG.index}` : ''}
- 实现者报告：status=${impl.status}；summary=${impl.summary}；changedFiles=${impl.changedFiles.join('、')}
${impl.dispatch ? `- 首次实现由外部实现者完成（model=${impl.dispatch.model}，fallback=${impl.dispatch.fallback}），报告中的绿阶段为 Implement 步骤自己运行的结果；外部报告摘要：${impl.dispatch.note}` : ''}
- 测试阶段（已通过测试审查）：status=${testReport.status}；summary=${testReport.summary || '无'}
- BASE_SHA：${baseSha}
- 计划文件 ${planPath(stage)} 中本 Stage 后续 Task 用于判断哪些集成由后续承担

## 独立验证

不要信任实现者报告。读取：git status --short、git diff ${baseSha}、git diff --stat ${baseSha}，以及 status 中列出的新增未跟踪文件。${LOCAL_FILES_NOTE}

## 检查

1. 缺失要求：Task 每项要求、计划规定的测试与边界行为是否实现。测试阶段按测试取舍跳过、并已通过测试审查的计划测试场景不算缺失。
2. 多余内容：是否实现后续 Task 职责、是否增加最终需求未要求的功能、是否新增计划未要求或属于“不写测试”类别的测试、是否过度抽象。
3. 最终状态设计：是否使用设计定义的最终接口与命名，是否偏离术语表。
4. 开发期兼容机制：新旧接口并存、adapter、双读双写、临时 schema、feature flag 分批迁移、为中间服务保留的旧调用链。除非设计明确要求长期兼容，否则判为多余实现。
5. 数据安全：是否可能丢失、重复或错误转换数据，计划要求的数据保护是否实现。
6. 计划进度勾选、只读文件是否被误改。

当前 Task 无法完整构建、服务无法启动、旧调用方暂时不可用，本身不是问题；只有当前 Task 自身职责缺失，或未完成内容没有后续 Task 承担，才判 NEEDS_CHANGES。

不要修改任何文件，不要执行 Git 写操作。输出严格符合 schema。`

const qualityPrompt = ({ stage, task, baseSha, impl, testReport }) => `你在做 ${task.id}：${task.title} 的代码质量审查（与规格审查并行，只判断代码质量，规格符合性由规格审查负责）。仓库 ${CFG.repo}。

## 输入

- Task 摘要：${task.title}
${designLine(stage)}
- BASE_SHA：${baseSha}
- 测试文件（红阶段由独立测试编写者产出）：${testFilesText(testReport)}
- 测试结果：红阶段 ${(testReport && testReport.redPhase) || '未记录'}；绿阶段 ${impl.greenPhase || '未记录'}
- 若实现者改动了上述测试文件，核对其 summary 是否给出与 Task 要求冲突的理由；无理由的弱化判为 critical。

## 审查范围

读取 git status --short、git diff --stat ${baseSha}、git diff ${baseSha}，以及状态中列出的新增未跟踪文件。只审查本 Task 产生的差异，不报告未修改的既有问题。${LOCAL_FILES_NOTE}

## 检查

1. 正确性：逻辑、边界与错误条件、数据损坏或无声吞错。
2. 清晰度与维护性：命名是否符合术语表，职责是否清晰，是否有重复或不必要抽象，是否遵循代码库已有模式。
3. 测试质量：需要测试时是否观察到有效红阶段；断言是否针对真实行为而不是只断言 mock；进入不同分支的行为是否都有断言；是否存在文本断言、“已删除”断言、实现细节断言、中间状态断言或与已有测试重复的测试；测试名是否不含 Stage、Task 或计划编号。
4. 文件范围：是否只改允许文件，新文件是否有明确职责，是否漏查直接调用方。
5. 最终状态优先：标记新旧接口并存、adapter、双读双写、临时 schema、feature flag 迁移与旧调用链保留。

当前 Task 无法完整构建或无法部署不是质量问题，前提是未完成集成属于后续 Task；本 Task 自身测试失败、计划外失败或数据风险仍阻塞。

分级口径：critical 是错误行为、数据风险或测试被无理由弱化；important 是会影响后续维护或集成的问题；minor 是命名、注释、局部写法等不影响行为的意见。只有 critical 或 important 非空时 verdict 才为 NEEDS_CHANGES；只有 minor 时 verdict 为 APPROVED，minor 会记入 concerns 留待人工处理，不触发修复。

不要修改任何文件，不要执行 Git 写操作。输出严格符合 schema。`

const commitPrompt = ({ stage, task, allowPlanAppend }) => `你负责提交 ${task.id}：${task.title}。仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。测试审查、实现、规格审查、质量审查均已通过。

## 步骤

1. 读取 ${planPath(stage)}，把进度清单中 “${task.id}” 对应的 \`- [ ]\` 改为 \`- [x]\`，只改这一行。${allowPlanAppend ? '计划末尾已追加的修复 Task 小节一并保留，不要删除。' : ''}
2. git status --short，确认待提交内容只包含本 Task 的代码、测试与计划进度更新；出现无关文件时不要提交，返回 committed=false 并说明。${LOCAL_FILES_NOTE}
3. git add 只添加这些文件与 ${planPath(stage)}（不要 git add -A，不要 git add .）。
4. 使用下面提交信息提交，标题与正文之间空一行，正文末尾追加 trailer 行 \`Co-Authored-By: Claude <noreply@anthropic.com>\`：

标题：${task.commitMessage.split('\n')[0]}
${task.commitMessage.split('\n').slice(1).join('\n') || '（按计划补充中文正文，说明本 Task 的行为变化）'}

5. 提交后执行 git status --short 确认工作区干净，并用 git rev-parse HEAD 取 sha。

${GIT_RULES}

不要修改任何生产代码或测试，不要 amend 历史，不要 push。输出严格符合 schema。`

const stageStatusPrompt = (stage) => `你在更新 Stage ${stage} 的执行状态。仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。

步骤：
1. 读取 ${CFG.index}，找到 “#### Stage ${stage}：” 小节中的 “- 执行状态：” 行，改为 “- 执行状态：已完成”。只改这一行。
2. git status --short，确认只有 ${CFG.index} 被修改；出现其他改动时不要提交，返回 committed=false 并说明。${LOCAL_FILES_NOTE}
3. git add ${CFG.index}
4. git commit --amend --no-edit
5. git rev-parse HEAD 取 amend 后的 SHA，再执行 git status --short 确认工作区干净。

${GIT_RULES}

不要修改计划文件、代码或测试。输出严格符合 schema。`

const stageAppendPrompt = ({ stage, review, source = 'Stage 审查返回 NEEDS_CHANGES' }) => `你在为 Stage ${stage} 追加修复 Task。仓库 ${CFG.repo}，当前分支 ${CFG.devBranch}。

${source}，问题如下：

${review.issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n')}
${(review.fixTasks || []).length ? `\n审查者已给出修复 Task 草案，按草案落笔，缺失字段自行补全：\n${review.fixTasks.map((t, i) => `${i + 1}. ${t.title}\n   文件：${(t.files || []).join('、')}\n   提交信息：${t.commitMessage}\n   正文：${t.body}`).join('\n')}` : ''}

步骤：
1. 读取 ${planPath(stage)}，在文件末尾“## Stage 审查”之前追加 “### Task ${stage}-修复N：标题” 小节，一个修复 Task 对应一个 Draft，包含 **依赖**、**执行者**、**文件**、**提交信息**、#### Step 1 编写失败测试 / #### Step 2 实现最终行为 / #### Step 3 验证与整理，格式与既有 Task 完全一致。执行者固定写成独占一行的 \`**执行者：** ${EXECUTOR_DEFAULT}\`，位于 **依赖** 行之后、**文件** 之前：修复审查发现由 Claude 子代理完成，不写外部派发说明。修复不涉及必须有测试的行为时（例如删除重复或不值得保留的测试、调整命名、补充文档），Step 1 写成 “#### Step 1 确认无需新增测试”，写明取舍类别和替代验证。
2. 同时在进度清单末尾追加对应的 \`- [ ] Task ${stage}-修复N：标题\`，顺序与正文一致。
3. 修复 Task 必须有明确文件、行为、验证方式与提交信息，不新增设计决策。问题之间存在依赖时在 **依赖** 中写明先后。

只修改计划文件，不改代码，不执行 git add 或 git commit。完成后返回新增 Task 标题，每行一个。`

const verifyPrompt = (label) => `你在执行全量验证（${label}）。仓库 ${CFG.repo}。

运行：
cd ${CFG.repo}
${CFG.fullVerify}

这是记录性验证，结果交给后续审查判断：失败时引用真实输出片段，不要猜测原因，不要自行修复，也不要因失败中止。输出严格符合 schema。`

// finalState=true 用于收尾复审：此时全部 Stage 已完成，不再有“归属后续 Stage”的豁免，
// 也不附验证结果，因为复审通过后会重新执行最终全量验证。
const stageReviewPrompt = ({ stage, stageBaseSha, verify, previousIssues, finalState = false }) => `你在${previousIssues ? '复审' : '审查'} Stage ${stage} 的整体实现。仓库 ${CFG.repo}。

## 输入

${CFG.index ? `- 需求索引：${CFG.index}` : ''}
${designLine(stage)}
- Stage 计划：${planPath(stage)}
- STAGE_BASE_SHA：${stageBaseSha}
- HEAD_SHA：用 git rev-parse HEAD 获取
${previousIssues ? `\n## 上一轮问题\n\n${previousIssues.join('\n')}\n\n修复 Task 已提交，逐条确认是否解决，并检查修复是否引入新问题。\n` : ''}
${finalState ? `## 收尾状态

这是收尾阶段追加修复 Task 后的复审，全部 Stage 已完成，此时就是最终状态，不再存在“归属后续 Stage”的豁免。任何缺失、断连调用或过渡代码都计入 issues。复审通过后会重新执行最终全量验证。
` : `## 全量验证结果（记录性，非阻塞）

${verifyText(verify)}

验证失败本身不构成阻塞项。先归因：失败是否由本 Stage 的代码或测试缺陷造成，还是由后续 Stage 尚未实现的部分造成。
只有归因到本 Stage 的失败才计入 issues 并要求修复；属于后续 Stage 责任的失败在 coverage 中说明“归属后续 Stage”，不要求本 Stage 修复。
确实无法归因时按保守口径处理：写明判断依据与不确定性，不要臆断。
`}
## 范围

阅读 git diff ${stageBaseSha}..HEAD 与当前代码，不要信任计划勾选或历史报告。

## 检查

1. 设计覆盖：本 Stage 每项职责是否完成，计划的 Task 是否都有实际实现，是否遗漏接口、数据、错误处理或测试。
2. Task 间集成：各 Task 建立的接口与数据结构是否一致，是否有断连调用或重复职责，是否为后续 Stage 提供约定产物。
3. 最终状态方向：是否朝全部 Stage 完成后的最终架构推进，是否引入设计未要求的新旧接口并存、adapter、双读双写、临时 schema、feature flag 迁移或旧调用链。
4. 数据安全：是否可能丢失、重复或错误转换数据。
5. 测试取舍：本 Stage 新增的测试是否有同一行为的重复测试、文本断言、“已删除”断言或只验证中间状态的测试；本 Stage 改变或删除的行为，其旧测试是否已同步更新或删除。只在问题明确时列入 issues，对应修复 Task 只调整测试并写明无需新增测试。

${finalState ? '' : 'Stage 不是部署边界：整体构建暂时失败、服务暂时无法启动、后续 Stage 负责的调用方未迁移本身不是问题。\n'}
若 NEEDS_CHANGES，在 issues 中给出可直接执行的问题条目，在 fixTasks 中给出对应的修复 Task（标题、完整正文、文件、提交信息）。

不要修改文件，不要执行 Git 写操作。输出严格符合 schema。`

// 最终审查由独立审查者执行：本调用是一个 Claude 子代理，按 wf-model-dispatch 挑选与主 agent 不同厂商的模型，
// 以 read 模式调用 dispatchScript，再把结果整理为 FINAL_SCHEMA。派发失败时由它自己审查（回退为 Claude 子代理）。
// 阻断与建议的定义只在 wf-model-dispatch 中维护，这里要求审查步骤原文粘贴，不在模板中复制规则正文。
const finalPrompt = ({ base, head, verify, round, previousBlockers, previousHead }) => {
  const second = round > 1
  return `你负责全需求的最终审查（第 ${round} 轮，上限 ${CFG.limits.finalReviewRounds} 轮）。仓库 ${CFG.repo}。

最终审查由独立审查者执行：你把审查派给外部模型，核实它的结论并整理为 schema；只有派发失败回退时才由你自己审查。本步骤只读。

## 审查输入

${CFG.index ? `- 需求索引：${CFG.index}` : ''}
- 全部设计：${CFG.stages.map((s) => designPath(s)).filter(Boolean).join('、') || '未提供设计文件'}
- 全部计划：${CFG.stages.map(planPath).join('、')}
${contextLine}
- IMPLEMENTATION_BASE_SHA：${base}
- HEAD_SHA：${head}
- 完整验证结果：${verifyText(verify)}
${second ? `- 上一轮阻断项：\n${previousBlockers.map((b, i) => `  ${i + 1}. ${b}`).join('\n')}\n- 修复差异范围：${previousHead}..${head}` : ''}

## 审查范围

${second
    ? `第二轮：只核对上一轮每个阻断项是否已修复，以及 git diff ${previousHead}..${head} 范围内的改动是否引入新问题；不重新审查未改动的部分。`
    : `第一轮：阅读 git diff ${base}..${head} 的全部差异与最终代码，不要信任计划勾选或历史报告。`}

## 检查

1. 完整需求：需求索引中每项成功标准是否满足，明确排除的功能是否没有实现，全部 Stage 职责是否完成。
2. 跨 Stage 集成：组件接口、数据结构、错误类型是否一致，数据流是否符合设计，是否存在断连调用链或未迁移调用方。
3. 最终架构：是否符合设计的最终结构，术语是否与术语表一致，旧实现、临时接口、过渡代码以及只验证中间状态或已删除行为的测试是否清除。
4. 数据安全：迁移与最终约束是否正确，是否会丢失、重复或错误转换数据。
5. 完整验证：上方验证结果是否覆盖构建、类型检查、lint、测试；未配置的验证项是否有代码库证据。

${DISPATCH_RULES('read')}

## 步骤

1. 按 ${CFG.dispatchSkill}“挑选模型”与“独立审查者”两节选择模型：你的模型继承自主 agent，选择 label 显示为与你不同厂商的模型。
2. 写提示文件 ${CFG.dispatchDir}/reviewer-final-r${round}.md，写全：上方“审查输入”“审查范围”“检查”三节；“本次审查只读，不修改任何文件”；从 ${CFG.dispatchSkill}“独立审查者”一节原文粘贴阻断与建议的定义（含 Critical / Important / Minor 的归类规则），并要求说不清触发条件与发生过程的发现归为建议；输出格式（审查轮次、需求状态、集成状态、架构状态、验证状态、${second ? '上一轮阻断项逐项核对、' : ''}阻断项每项含位置、问题、触发条件、发生过程，建议每项一行，评估 APPROVED 表示没有阻断项）。
3. 以 read 模式调用脚本，结果文件 ${CFG.dispatchDir}/reviewer-final-r${round}-result.md。
4. 退出码 0 时读取结果文件，按以下规则整理为 schema：
   - 每个阻断项都到代码中核实位置与发生过程；核实不成立的不列入 blockers，在 suggestions 中写一行说明不采纳的理由。
   - 不满足阻断定义的发现一律写入 suggestions，每项一行，附文件与行号。
   - 不要自行新增外部审查者没有提出的阻断项；你在核实中发现的问题写入 suggestions，并注明来源为核实步骤。
5. 换模型两次后仍失败时回退：由你自己按上方输入、范围、检查与阻断定义完成审查，dispatch.fallback 为 true，note 写明失败的模型、错误摘要与回退方式。
6. 填写 dispatch：role 为“独立审查者”，runner、model 为最后一次实际调用所用的值，gitStateChanged 为 false，resultFile 为结果文件路径。

## 输出

- round 为 ${round}；${second ? 'previousBlockersCheck 逐项写上一轮阻断项已修复或未修复及依据；' : 'previousBlockersCheck 写空字符串；'}
- blockers 只放满足阻断定义且已核实的问题；为空时 verdict 为 APPROVED，否则为 NEEDS_CHANGES。
- blockers 非空时，在 fixTasks 中为每个阻断项给出可直接执行的修复 Task（标题、完整正文、文件、提交信息），修复会追加到最后一个 Stage 的计划；建议项不生成修复 Task。

${GIT_BAN}

不要修改仓库中的文件（${CFG.dispatchDir}/ 下的提示与结果文件除外）。输出严格符合 schema。`
}

const mergePrompt = ({ stage, expectedBaseSha }) => `你在执行 Stage ${stage} 的分支合并。仓库 ${CFG.repo}。

设原分支 x=${CFG.baseBranch}，开发分支 y=${CFG.devBranch}。

## 步骤

1. 执行 git switch ${CFG.baseBranch}
2. 执行 git rev-parse HEAD，确认等于 ${expectedBaseSha}。不一致时不要合并，返回 merged=false 并在 error 中说明两个 SHA。
3. 执行 git merge --no-ff ${CFG.devBranch}，合并信息：

merge: 完成 Stage ${stage}

集成 Stage ${stage} 的全部 Task、测试及进度记录。

4. 出现冲突时执行 git merge --abort，返回 conflict=true 并列出冲突文件，不要自行选择冲突内容。
5. 合并成功后记录 merge commit SHA，执行 git switch ${CFG.devBranch} 回到开发分支。
6. 执行 git status --short 确认工作区干净。${LOCAL_FILES_NOTE}

${GIT_RULES}

不要修改任何文件，不要 push，不要删除分支。输出严格符合 schema。`


// 复审时附上上一轮问题：先逐条核对是否解决，再看修复是否引入新问题；
// 不允许对上一轮已看过的代码追加新的非阻塞意见，否则每轮都会冒出新问题而无法收敛。
const previousIssuesBlock = (previousIssues) =>
  previousIssues && previousIssues.length
    ? `\n\n## 上一轮问题\n\n${previousIssues.map((issue, index) => `${index + 1}. ${issue}`).join('\n')}\n\n这是复审。先逐条确认上述问题是否已解决，未解决的继续列出；再检查本轮修复是否引入新问题。上一轮已审查过且未提出的代码，本轮不再新增问题，除非属于阻塞级缺陷（规格缺失、数据风险、critical）。`
    : ''

const isBlockedStatus = (result) => result.status === 'BLOCKED' || result.status === 'NEEDS_CONTEXT'

// TESTS_WRITTEN 必须带红阶段证据与测试文件；NOT_APPLICABLE 必须在 redPhase 写明取舍类别与替代验证。
const testReportGap = (tests) => {
  if (tests.status === 'NOT_APPLICABLE') return tests.redPhase ? '' : '声明不适用但未说明理由'
  if (!tests.redPhase) return '未提供红阶段证据'
  if (!tests.testFiles.length) return '未返回测试文件清单'
  return ''
}

const fail = (blocked) => {
  report.blocked = blocked
}

// 规格与质量审查都是只读步骤，同一轮内并行执行；两者都通过才进入提交。
// 任一未通过时合并两份问题清单交给同一个修复者，修复后两者都重新审查，
// 因为针对一方的修复可能破坏另一方已通过的结论。
// minor 不触发修复，只保留最后一轮的 minor 写入 concerns，避免已修掉的旧意见混入报告。
async function runReviewLoop(task, stage, baseSha, initialImpl, testReport) {
  let impl = initialImpl
  let previousIssues = null
  for (let round = 0; round < CFG.limits.reviewRounds; round++) {
    const tag = nth(taskTag(stage, task), round)
    const previous = previousIssuesBlock(previousIssues)
    const [spec, quality] = await parallel([
      () => call('spec', specPrompt({ stage, task, baseSha, impl, testReport }) + previous, {
        label: `Spec: ${tag}`,
        schema: SPEC_SCHEMA,
      }),
      () => call('quality', qualityPrompt({ stage, task, baseSha, impl, testReport }) + previous, {
        label: `Quality: ${tag}`,
        schema: QUALITY_SCHEMA,
      }),
    ])
    if (!spec) return { ok: false, reason: 'spec reviewer 无返回' }
    if (!quality) return { ok: false, reason: 'quality reviewer 无返回' }

    const minorIssues = quality.minor.map((issue) => `[minor] ${issue}`)
    const specIssues = spec.status === 'SPEC_COMPLIANT' ? [] : [...spec.missing, ...spec.extra, ...spec.designDeviations, ...spec.dataRisks]
    // 质量结论以 critical/important 为准：审查者误把只有 minor 的结果判成 NEEDS_CHANGES 时按通过处理。
    const qualityIssues = [...quality.critical, ...quality.important]
    if (spec.status !== 'SPEC_COMPLIANT' && !specIssues.length) return { ok: false, reason: 'spec 审查未通过但未给出具体问题' }
    if (!specIssues.length && !qualityIssues.length) return { ok: true, impl, minorIssues }

    const issues = [...specIssues.map((issue) => `[规格] ${issue}`), ...qualityIssues.map((issue) => `[质量] ${issue}`)]
    log(`${task.id} 审查 NEEDS_CHANGES（第 ${round + 1} 轮）：规格 ${specIssues.length} 条，质量 ${qualityIssues.length} 条`)
    previousIssues = issues
    // 最后一轮仍未通过时不再修复：修复后没有复审，结果无法确认。
    if (round === CFG.limits.reviewRounds - 1) break

    // 每轮都是新的修复者：交给它原 Task、本轮问题与上一轮实现报告，不续接上一轮代理。
    const fixed = await call('reviewFix', fixPrompt({ task, reviewKind: '规格与代码质量', issues, testReport, prevReport: impl }), {
      label: nth(`ImplFix: ${taskTag(stage, task)}`, round + 1),
      schema: IMPL_SCHEMA,
    })
    if (!fixed) return { ok: false, reason: '审查问题修复无返回' }
    if (isBlockedStatus(fixed)) {
      return { ok: false, reason: `审查问题修复失败：${fixed.blockingReason || fixed.missingContext}` }
    }
    impl = fixed
  }
  return { ok: false, reason: `规格与质量审查在 ${CFG.limits.reviewRounds} 轮内未同时通过：${(previousIssues || []).join('；')}` }
}

// 测试审查循环：未通过时打回测试编写者修复，复审附上一轮问题。baseSha 固定不变，保证 Task 审查范围不漂移。
// 修复可以在 TESTS_WRITTEN 与 NOT_APPLICABLE 之间切换（补写遗漏的测试，或删掉不值得保留的测试），切换后照常复审。
async function runTestReviewLoop(stage, task, initialTests) {
  let tests = initialTests
  let previousIssues = null
  for (let round = 0; round < CFG.limits.reviewRounds; round++) {
    const review = await call('testReview', testReviewPrompt({ stage, task, testReport: tests }) + previousIssuesBlock(previousIssues), {
      label: nth(`TestRev: ${taskTag(stage, task)}`, round),
      schema: TEST_REVIEW_SCHEMA,
    })
    if (!review) return { ok: false, reason: '测试审查无返回' }
    const issues = [
      ...review.necessary.map((issue) => `[必要性] ${issue}`),
      ...review.sufficient.map((issue) => `[充分性] ${issue}`),
      ...review.alignment.map((issue) => `[一致性] ${issue}`),
      ...review.redValidity.map((issue) => `[红阶段] ${issue}`),
    ]
    if (review.verdict === 'APPROVED' && !issues.length) return { ok: true, tests }
    if (!issues.length) return { ok: false, reason: '测试审查未通过但未给出具体问题' }
    log(`${task.id} 测试审查 NEEDS_CHANGES（第 ${round + 1} 轮）：${issues.length} 条`)
    previousIssues = issues
    // 最后一轮仍未通过时不再修复：修复后没有复审，结果无法确认。
    if (round === CFG.limits.reviewRounds - 1) break

    const fixed = await call('testFix', testFixPrompt({ stage, task, issues, prevReport: tests }), {
      label: nth(`TestFix: ${taskTag(stage, task)}`, round + 1),
      schema: TEST_SCHEMA,
    })
    if (!fixed) return { ok: false, reason: '测试修复无返回' }
    if (isBlockedStatus(fixed)) return { ok: false, reason: `测试修复阻塞：${fixed.blockingReason || fixed.missingContext}` }
    const gap = testReportGap(fixed)
    if (gap) return { ok: false, reason: `${task.id} 测试修复后${gap}` }
    tests = { ...fixed, baseSha: tests.baseSha }
  }
  return { ok: false, reason: `测试审查在 ${CFG.limits.reviewRounds} 轮内未通过：${(previousIssues || []).join('；')}` }
}

// 阻塞类返回最多补 implRetries 次上下文，每次都交给全新代理，避免沿用上一次的错误假设。
// 外部调用改动了 Git 状态（dispatch 退出码 3）时不重试：HEAD 或分支已变化，再派发只会叠加风险。
const gitStateChanged = (result) => Boolean(result && result.dispatch && result.dispatch.gitStateChanged)

async function withContextRetry(run, label, kind, schema, stage) {
  let result = await call(kind, run(''), { label, schema })
  for (let retry = 0; result && isBlockedStatus(result) && !gitStateChanged(result) && retry < CFG.limits.implRetries; retry++) {
    result = await call(kind, run(extraContextFor(stage, result)), { label: nth(label, retry + 1), schema })
  }
  return result
}

async function implementOneTask(stage, task, allowPlanAppend) {
  // 外部实现者 Task 必须带派发说明：计划缺口应在文档审查阶段补齐，执行中不自行降级为 Claude 子代理。
  const external = isExternalTask(task)
  if (external && !String(task.dispatchNotes || '').trim()) {
    return { ok: false, reason: `${task.id} 执行者为${EXECUTOR_EXTERNAL}，但计划中缺少“外部派发说明”` }
  }

  // 第一步：只写失败测试。测试编写者不得改生产代码，因此红阶段是工作区里的客观事实。
  // 外部实现者 Task 同样由 TestDesign 的 Claude 子代理写测试，外部模型只负责让测试转绿。
  let tests = await withContextRetry(
    (extraContext) => testPrompt({ stage, task, extraContext }),
    `Test: ${taskTag(stage, task)}`,
    'test',
    TEST_SCHEMA,
    stage,
  )
  if (!tests) return { ok: false, reason: '测试编写者无返回' }
  if (isBlockedStatus(tests)) return { ok: false, reason: `测试编写阻塞：${tests.blockingReason || tests.missingContext}` }
  if (!tests.baseSha) return { ok: false, reason: `${task.id} 测试编写者未返回 BASE_SHA` }
  const gap = testReportGap(tests)
  if (gap) return { ok: false, reason: `${task.id} 测试编写者${gap}` }
  log(tests.status === 'TESTS_WRITTEN' ? `${task.id} 红阶段就绪：${tests.testFiles.length} 个测试文件` : `${task.id} 声明不适用测试：${tests.redPhase}`)

  // 测试审查通过后才进入实现，避免实现者被迫迎合错误或不充分的测试。
  // 不适用声明同样审查：不成立时由测试修复补写测试，再进入实现。
  const testReview = await runTestReviewLoop(stage, task, tests)
  if (!testReview.ok) return { ok: false, reason: testReview.reason }
  tests = testReview.tests

  // 第二步：让已存在的失败测试转绿。实现者不得删改测试来迎合自己。
  // 外部实现者 Task 换用派发提示，phase、调用类型与 label 不变。
  const impl = await withContextRetry(
    (extraContext) => (external ? implExternalPrompt : implPrompt)({ stage, task, testReport: tests, extraContext }),
    `Impl: ${taskTag(stage, task)}`,
    'impl',
    IMPL_SCHEMA,
    stage,
  )
  if (!impl) return { ok: false, reason: '实现者无返回' }
  // 派发记录取自首次实现的报告：runReviewLoop 会用修复者的报告覆盖 impl，那里不再有 dispatch。
  const dispatch = external && impl.dispatch ? { stage, task: task.id, ...impl.dispatch } : null
  if (dispatch) report.dispatches.push(dispatch)
  if (gitStateChanged(impl)) {
    return { ok: false, reason: `${task.id} 外部实现者改动了 Git 状态（退出码 3），已停止：${impl.blockingReason || impl.dispatch.note}` }
  }
  if (isBlockedStatus(impl)) return { ok: false, reason: `实现阻塞：${impl.blockingReason || impl.missingContext}` }
  if (external && !impl.dispatch) return { ok: false, reason: `${task.id} 外部实现者 Task 未返回派发记录` }
  if (tests.status === 'TESTS_WRITTEN' && !impl.greenPhase) return { ok: false, reason: `${task.id} 实现者未提供绿阶段证据` }

  // 审查范围固定从测试阶段开始前的 HEAD 起算，测试与实现差异一起纳入审查。
  const baseSha = tests.baseSha

  const review = await runReviewLoop(task, stage, baseSha, impl, tests)
  if (!review.ok) return { ok: false, reason: review.reason }

  const commit = await call('commit', commitPrompt({ stage, task, allowPlanAppend }), {
    label: `Commit: ${taskTag(stage, task)}`,
    schema: COMMIT_SCHEMA,
  })
  if (!commit || !commit.committed) return { ok: false, reason: `提交失败：${commit ? commit.error : '无返回'}` }
  if (!commit.cleanAfter) return { ok: false, reason: `${task.id} 提交后工作区不干净` }

  log(`${task.id} 已提交 ${commit.sha.slice(0, 8)}：${(commit.commitMessage || task.commitMessage).split('\n')[0]}`)
  const allConcerns = [
    ...(review.impl.status === 'DONE_WITH_CONCERNS' ? [review.impl.summary] : []),
    ...(review.minorIssues || []),
  ]
  return {
    ok: true,
    sha: commit.sha,
    concerns: allConcerns.join(' | '),
    executor: external ? EXECUTOR_EXTERNAL : EXECUTOR_DEFAULT,
    dispatch,
  }
}

// allowDirtyPlan：追加修复 Task 后计划文件必然处于未提交状态，此时只允许计划文件是脏的。
async function runStageTasks({ stage, stageReport, allowDirtyPlan, label }) {
  const plan = await call('scout', scoutPrompt(stage), { label, schema: TASK_LIST_SCHEMA })
  if (!plan) return { ok: false, reason: 'scout 无返回' }

  const unexpected = (allowDirtyPlan ? plan.dirtyFiles.filter((file) => file !== planPath(stage)) : plan.dirtyFiles).filter(
    (file) => !isLocalFile(file),
  )
  if (!plan.clean && unexpected.length) {
    return { ok: false, reason: `工作区存在非计划文件改动：${unexpected.join('、')}` }
  }
  if (allowDirtyPlan && !plan.tasks.length) return { ok: false, reason: '追加修复 Task 后未读到未完成 Task' }

  for (const task of plan.tasks) {
    const result = await implementOneTask(stage, task, allowDirtyPlan)
    if (!result.ok) return { ok: false, taskId: task.id, reason: result.reason }
    stageReport.tasks.push({ id: task.id, sha: result.sha, concerns: result.concerns, executor: result.executor, dispatch: result.dispatch })
    stageReport.commitShas.push(result.sha)
  }
  return { ok: true, stageTitle: plan.stageTitle }
}

// 追加修复 Task 并走完标准 Task 循环（测试、测试审查、实现、并行审查、提交）。
// scope 区分 Stage 修复（S2）与收尾修复（S2 final），round 为修复轮次，用于 label。
async function repairWith({ stage, stageReport, issues, fixTasks, source, scope, round }) {
  const appended = await call('append', stageAppendPrompt({ stage, review: { issues, fixTasks }, source }), {
    label: nth(`StageRev: ${scope} append`, round),
  })
  if (!appended) return { ok: false, reason: '追加修复 Task 失败' }
  return runStageTasks({ stage, stageReport, allowDirtyPlan: true, label: nth(`Scout: ${scope}`, round) })
}

const stageList = (args && Array.isArray(args.stages) && args.stages.length ? args.stages : CFG.stages)
  .slice()
  .sort((a, b) => a - b)
const report = {
  implementationBaseSha: null,
  devBranch: CFG.devBranch,
  baseBranch: CFG.baseBranch,
  stages: [],
  blocked: null,
  finalVerify: null,
  finalReview: null,
  // 每次多模型派发一行：stage、task（最终审查为 'final'）、role、runner、model、fallback、resultFile、note。
  dispatches: [],
}

const mergeEnabled = CFG.mergeEnabled && stageList.length > 0
// 最终验证与最终审查只在配置里的最后一个 Stage 执行；通过 args 只跑前几个 Stage 时不触发。
const lastConfiguredStage = CFG.stages.slice().sort((a, b) => a - b)[CFG.stages.length - 1]

const unknownStages = stageList.filter((stage) => !planPath(stage))
if (unknownStages.length) {
  fail({ stage: 'preflight', reason: `Stage ${unknownStages.join('、')} 没有对应计划文件` })
  return report
}
if (mergeEnabled && CFG.devBranch === CFG.baseBranch) {
  fail({ stage: 'preflight', reason: `devBranch 与 baseBranch 同为 ${CFG.devBranch}，无法执行 Stage 合并，请修正 CFG 后重跑` })
  return report
}

// ---- Scout：基线检查，任何不满足都直接停止，不带着脏工作区开始 ----
const preflight = await call('preflight', preflightPrompt(), { label: 'Scout: preflight', schema: PREFLIGHT_SCHEMA })
if (!preflight) {
  fail({ stage: 'preflight', reason: '基线检查无返回' })
  return report
}
if (!preflight.branchMatches) {
  fail({ stage: 'preflight', reason: `当前分支 ${preflight.branch} 不是约定的开发分支 ${CFG.devBranch}` })
  return report
}
// 只有全部脏文件都在本地目录下时才放行；判为不干净却未列出文件时仍按不干净停止。
const preflightDirty = preflight.dirtyFiles.filter((file) => !isLocalFile(file))
if (!preflight.clean && (preflightDirty.length || !preflight.dirtyFiles.length)) {
  fail({ stage: 'preflight', reason: '工作区不干净', dirtyFiles: preflightDirty })
  return report
}
report.implementationBaseSha = preflight.headSha
log(`IMPLEMENTATION_BASE_SHA=${preflight.headSha}`)

let expectedBaseSha = ''
if (mergeEnabled) {
  const baseHead = await call('readSha', readShaPrompt(CFG.baseBranch), { label: 'Scout: base HEAD' })
  expectedBaseSha = baseHead ? baseHead.trim() : ''
  if (!expectedBaseSha) {
    fail({ stage: 'preflight', reason: `无法读取基线分支 ${CFG.baseBranch} 的 HEAD` })
    return report
  }
}

for (const stage of stageList) {
  const stageReport = {
    stage,
    title: null,
    stageBaseSha: null,
    tasks: [],
    commitShas: [],
    stageReview: null,
    verify: null,
    statusSha: null,
    merge: null,
  }
  // 先登记再执行，任何 break 路径都不需要再补 push，报告里每个 Stage 只出现一次。
  report.stages.push(stageReport)

  const headNow = await call('readSha', readShaPrompt('HEAD'), { label: `Scout: S${stage} HEAD` })
  stageReport.stageBaseSha = headNow ? headNow.trim() : ''
  if (!stageReport.stageBaseSha) {
    fail({ stage, reason: '无法读取 Stage 基线 SHA' })
    break
  }

  const tasks = await runStageTasks({ stage, stageReport, allowDirtyPlan: false, label: `Scout: S${stage}` })
  if (!tasks.ok) {
    fail({ stage, task: tasks.taskId, reason: tasks.reason })
    break
  }
  stageReport.title = tasks.stageTitle || `Stage ${stage}`

  // ---- Verify：Stage 验证只做记录，交给 Stage 审查归因 ----
  stageReport.verify = await call('verify', verifyPrompt(`Stage ${stage}`), { label: `Verify: S${stage}`, schema: VERIFY_SCHEMA })
  if (stageReport.verify && !stageReport.verify.passed) log(`Stage ${stage} 全量验证未通过，交 Stage 审查归因`)

  // ---- StageRev：审查驱动修复，修复后重新验证与复审 ----
  let review = await call('stageReview', stageReviewPrompt({ stage, stageBaseSha: stageReport.stageBaseSha, verify: stageReport.verify }), {
    label: `StageRev: S${stage}`,
    schema: STAGE_REVIEW_SCHEMA,
  })

  for (let repair = 0; review && review.verdict === 'NEEDS_CHANGES' && repair < CFG.limits.stageRepairs; repair++) {
    if (!review.issues.length) break
    log(`Stage ${stage} 审查 NEEDS_CHANGES：${review.issues.length} 条，追加修复 Task（第 ${repair + 1} 轮）`)
    const fixed = await repairWith({
      stage,
      stageReport,
      issues: review.issues,
      fixTasks: review.fixTasks,
      scope: `S${stage}`,
      round: repair + 1,
    })
    if (!fixed.ok) {
      fail({ stage, task: fixed.taskId, reason: fixed.reason })
      break
    }

    stageReport.verify = await call('verify', verifyPrompt(`Stage ${stage} 修复后第 ${repair + 1} 轮`), {
      label: nth(`Verify: S${stage}`, repair + 1),
      schema: VERIFY_SCHEMA,
    })
    review = await call(
      'stageReview',
      stageReviewPrompt({ stage, stageBaseSha: stageReport.stageBaseSha, verify: stageReport.verify, previousIssues: review.issues }),
      { label: nth(`StageRev: S${stage}`, repair + 1), schema: STAGE_REVIEW_SCHEMA },
    )
  }
  stageReport.stageReview = review
  if (report.blocked) break
  if (!review || review.verdict !== 'APPROVED') {
    fail({ stage, reason: `Stage ${stage} 审查未通过：${review ? review.issues.join('；') || '未给出具体问题' : '无返回'}` })
    break
  }

  // ---- 最终验证与最终审查：只在最后一个 Stage、状态 amend 与合并之前执行 ----
  if (stage === lastConfiguredStage) {
    // 最终验证必须全绿。两类上限分开计：
    // - finalRepairs：最终验证失败与收尾复审 NEEDS_CHANGES 触发的修复，避免某一类问题反复横跳时无限追加修复 Task；
    // - finalReviewRounds：最终审查轮次，与 wf-model-dispatch“独立审查者”一节一致，最终审查触发的修复不计入 finalRepairs。
    let limitedRepairs = 0
    let repairSeq = 0 // 只用于 label 编号，三类修复连续编号
    let attempt = 0
    let reviewRound = 0
    let previousBlockers = null
    let previousHead = null

    // 追加修复 Task 并走标准 Task 循环，随后复审最后一个 Stage；复审再要求修改时继续修复。
    // counted=false 只用于最终审查触发的第一次修复；之后的收尾复审修复照常计入 finalRepairs。
    // 返回 null 表示修复与复审都已通过，否则返回阻塞原因。
    const finalRepair = async (issues, fixTasks, source, counted = true) => {
      let pending = { issues, fixTasks, source, counted }
      while (true) {
        if (pending.counted && limitedRepairs >= CFG.limits.finalRepairs) {
          return `${pending.source}，收尾修复已达 ${CFG.limits.finalRepairs} 轮上限：${pending.issues.join('；')}`
        }
        if (pending.counted) limitedRepairs++
        repairSeq++
        log(`${pending.source}：${pending.issues.length} 条，追加修复 Task 到 Stage ${stage}（收尾第 ${repairSeq} 次修复）`)
        const fixed = await repairWith({
          stage,
          stageReport,
          issues: pending.issues,
          fixTasks: pending.fixTasks,
          source: pending.source,
          scope: `S${stage} final`,
          round: repairSeq,
        })
        if (!fixed.ok) return `${fixed.taskId ? `${fixed.taskId}：` : ''}${fixed.reason}`

        const recheck = await call(
          'stageReview',
          stageReviewPrompt({ stage, stageBaseSha: stageReport.stageBaseSha, previousIssues: pending.issues, finalState: true }),
          { label: nth(`StageRev: S${stage} final`, repairSeq), schema: STAGE_REVIEW_SCHEMA },
        )
        stageReport.stageReview = recheck
        if (!recheck) return `Stage ${stage} 收尾复审无返回`
        if (recheck.verdict === 'APPROVED') return null
        if (!recheck.issues.length) return `Stage ${stage} 收尾复审未通过但未给出具体问题`
        pending = { issues: recheck.issues, fixTasks: recheck.fixTasks, source: `Stage ${stage} 收尾复审返回 NEEDS_CHANGES`, counted: true }
      }
    }

    // 每次修复与复审通过后都回到循环顶部：重新完整验证，验证通过才做最终审查。
    while (true) {
      attempt++
      report.finalVerify = await call('verify', verifyPrompt(`全部 Stage 最终验证第 ${attempt} 次`), {
        label: nth('Verify: final', attempt - 1),
        schema: VERIFY_SCHEMA,
      })
      if (!report.finalVerify || !report.finalVerify.passed) {
        // 最终审查只看全绿的代码，验证失败时先修复，不浪费一次审查。
        report.finalReview = null
        const failures = report.finalVerify && report.finalVerify.failures.length ? report.finalVerify.failures : ['最终全量验证未通过，未取得失败明细']
        const blocked = await finalRepair(failures, [], '最终全量验证未通过')
        if (blocked) {
          fail({ stage: 'final', reason: `${blocked}\n${verifyText(report.finalVerify)}` })
          break
        }
        continue
      }

      const headRaw = await call('readSha', readShaPrompt('HEAD'), { label: nth('Verify: final HEAD', attempt - 1), phase: 'Verify' })
      const head = (headRaw || '').trim()
      // 第二轮的修复差异范围从第一轮的 HEAD 起算，取不到真实 SHA 时无法限定范围。
      if (!head) {
        fail({ stage: 'final', reason: '无法读取最终审查使用的 HEAD SHA' })
        break
      }
      reviewRound++
      report.finalReview = await call(
        'finalReview',
        finalPrompt({ base: report.implementationBaseSha, head, verify: report.finalVerify, round: reviewRound, previousBlockers, previousHead }),
        { label: nth('StageRev: final', reviewRound - 1), schema: FINAL_SCHEMA },
      )
      if (!report.finalReview) {
        fail({ stage: 'final', reason: `最终审查第 ${reviewRound} 轮无返回` })
        break
      }
      if (report.finalReview.dispatch) report.dispatches.push({ stage: 'final', task: 'final', ...report.finalReview.dispatch })
      // 只看阻断项：建议项写入报告，不阻止合并；verdict 与 blockers 不一致时以 blockers 为准。
      const blockers = (report.finalReview.blockers || []).map(blockerText)
      if (!blockers.length) break
      log(`最终审查第 ${reviewRound} 轮：阻断 ${blockers.length} 项，建议 ${(report.finalReview.suggestions || []).length} 项`)
      if (reviewRound >= CFG.limits.finalReviewRounds) {
        // 两轮后仍有阻断项：停止修复，不 amend 状态、不合并最后一个 Stage，交用户决定。
        fail({
          stage: 'final',
          reason: `最终审查 ${reviewRound} 轮后仍有 ${blockers.length} 项阻断，已停止修复，未合并 Stage ${stage}：\n${blockers.join('\n')}`,
          blockers: report.finalReview.blockers,
        })
        break
      }
      previousBlockers = blockers
      previousHead = head
      const blocked = await finalRepair(blockers, report.finalReview.fixTasks || [], `最终审查第 ${reviewRound} 轮存在阻断项`, false)
      if (blocked) {
        fail({ stage: 'final', reason: blocked })
        break
      }
    }
    if (report.blocked) break
  }

  // ---- Commit：Stage 执行状态 amend 进本 Stage 最后一个 Task commit ----
  if (CFG.index) {
    const statusCommit = await call('stageStatus', stageStatusPrompt(stage), { label: `Commit: S${stage}`, schema: COMMIT_SCHEMA })
    if (!statusCommit || !statusCommit.committed || !statusCommit.cleanAfter) {
      fail({ stage, reason: `Stage ${stage} 状态更新失败：${statusCommit ? statusCommit.error || '工作区不干净' : '无返回'}` })
      break
    }
    stageReport.statusSha = statusCommit.sha
    log(`Stage ${stage} 执行状态已 amend 进 ${statusCommit.sha.slice(0, 8)}`)
  }

  // ---- Merge：按配置 --no-ff 合并回基线分支 ----
  if (mergeEnabled) {
    const merge = await call('merge', mergePrompt({ stage, expectedBaseSha }), {
      label: `Merge: S${stage}`,
      schema: MERGE_SCHEMA,
    })
    stageReport.merge = merge
    if (!merge) {
      fail({ stage, reason: `Stage ${stage} 合并无返回` })
      break
    }
    if (merge.conflict) {
      fail({ stage, reason: `Stage ${stage} 合并冲突：${(merge.conflictFiles || []).join('、')}；x=${merge.baseHeadBefore}，y=${merge.devHead}` })
      break
    }
    if (!merge.merged) {
      fail({ stage, reason: `Stage ${stage} 合并失败：${merge.error || '基线 HEAD 已变化'}` })
      break
    }
    if (!merge.cleanAfter) {
      fail({ stage, reason: `Stage ${stage} 合并后工作区不干净` })
      break
    }
    expectedBaseSha = merge.baseHeadAfter
    log(`Stage ${stage} 已 --no-ff 合并到 ${CFG.baseBranch}：${(merge.mergeSha || '').slice(0, 8)}`)
  }
}

return report
