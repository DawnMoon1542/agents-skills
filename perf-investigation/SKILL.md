---
name: perf-investigation
description: 排查性能问题与迭代优化单一指标的流程。排查模式先测基线并留下 trace 或 profile，再按"不做、不重复做、少做、晚做、趁用户不注意时做、并发做、做得更便宜"的成本顺序尝试修复，前后产物转入 sqlite 查询比对；迭代模式开始前写下停止条件（目标值与最少尝试次数），冻结测量 harness，一次只改一处，按 benchmark-checklist 的判定保留或回滚并逐次记录。触发于用户要求"排查为什么慢"、"定位性能瓶颈"、"性能优化"、"卡顿"、"把某个指标优化到目标值"、"持续优化"、"迭代优化"、"爬坡优化"、"profile 一下"、"火焰图"，或 "perf investigation"、"hillclimb"、"optimize until" 等场景。
---

# 性能排查与迭代优化

每个修复都要对应一次测量。不用读源码代替测量，也不凭读代码宣称有收益。

## 选择模式

- **排查模式**：用户报告一个具体的慢点，要找到原因并修掉。修到满足目标就结束。
- **迭代模式**：用户要把一个可测指标持续推向目标，例如 p50 延迟、包体积、内存峰值、eval 分数。这是一个"改一处、测一次、保留或回滚"的循环。

只要求修一次的用排查模式。用户给出目标值并希望反复尝试的用迭代模式。无法判断时用 AskUserQuestion 询问。

两种模式报告任何数字之前，都要按 benchmark-checklist 技能的七个问题审查，并使用它的判定词：更快、更慢、无可测差异、无法判定。

## 工具

使用前先用 `command -v <工具>` 确认存在。未安装的工具不擅自安装，向用户说明安装命令，由用户决定。剖析结果、trace 和采样文件写到当前工作目录的 `tmp/bench/` 下。

| 用途 | macOS 命令 | 来源 |
|---|---|---|
| Node.js CPU profile | `node --cpu-prof --cpu-prof-dir=tmp/bench --cpu-prof-name=<名称>.cpuprofile <脚本>`；采样更密时加 `--cpu-prof-interval 100`（微秒） | 随 Node.js 提供 |
| 原生进程时间剖析 | `xctrace record --template 'Time Profiler' --time-limit 30s --output tmp/bench/<名称>.trace --launch -- <可执行文件完整位置> <参数>` | 随 Xcode 提供；macOS 没有 `timeout` 命令，用 `--time-limit` 限定时长 |
| trace 导出 | `xctrace export --input tmp/bench/<名称>.trace --toc` 列出表；`xctrace export --input <trace> --xpath '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]' > tmp/bench/<名称>.xml` 导出采样 | 随 Xcode 提供 |
| 运行中进程采样 | `sample <pid> <秒数> -file tmp/bench/<名称>.txt` | 系统自带 |
| 单条命令的资源消耗 | `/usr/bin/time -l <命令>` | 系统自带；须写完整位置 |
| Python 剖析 | `uv run python -m cProfile -o tmp/bench/<名称>.prof <脚本>` | 随 Python 提供 |
| Python 采样剖析 | `py-spy record --subprocesses -o tmp/bench/<名称>.svg -- uv run python <脚本>` | 未随系统提供，安装命令 `brew install py-spy`；macOS 上通常需要 sudo；经 `uv run` 启动时 Python 是子进程，需要 `--subprocesses` |
| 重复运行取中位数 | `hyperfine --warmup 2 --runs 10 --export-json tmp/bench/<名称>.json '<命令 A>' '<命令 B>'` | 未随系统提供，安装命令 `brew install hyperfine`；没有时用循环脚本自行记录每次耗时 |
| 产物入库与比对 | `sqlite3`、`jq` | sqlite3 系统自带；jq 安装命令 `brew install jq` |

剖析器会拖慢被测程序。剖析放在不计入报告的运行中，报告数字来自不开剖析器的运行。

## 产物转 sqlite 比对

把前后两份产物载入同一个 sqlite 库，按函数和源码位置比较自身耗时。比对结论要落在具体函数上，"整体好像快了"不算比对。

Node.js 的 `.cpuprofile` 是 JSON，可以直接用 sqlite3 读取。把下面内容保存为 `tmp/bench/load.sql`：

```sql
CREATE TABLE IF NOT EXISTS nodes (run TEXT, id INTEGER, fn TEXT, url TEXT, line INTEGER);
CREATE TABLE IF NOT EXISTS samples (run TEXT, node_id INTEGER, dt_us INTEGER);
CREATE TEMP TABLE raw AS SELECT readfile(:file) AS j;
INSERT INTO nodes
SELECT :run, json_extract(n.value, '$.id'), json_extract(n.value, '$.callFrame.functionName'),
       json_extract(n.value, '$.callFrame.url'), json_extract(n.value, '$.callFrame.lineNumber') + 1
FROM raw, json_each(raw.j, '$.nodes') AS n;
-- samples 与 timeDeltas 按下标一一对应；先各自落成带主键的临时表再连接，直接连接两个 json_each 是平方复杂度
CREATE TEMP TABLE s (k INTEGER PRIMARY KEY, v INTEGER);
CREATE TEMP TABLE d (k INTEGER PRIMARY KEY, v INTEGER);
INSERT INTO s SELECT key, value FROM raw, json_each(raw.j, '$.samples');
INSERT INTO d SELECT key, value FROM raw, json_each(raw.j, '$.timeDeltas');
INSERT INTO samples SELECT :run, s.v, d.v FROM s JOIN d USING (k);
DROP TABLE raw;
DROP TABLE s;
DROP TABLE d;
```

每份产物载入一次，`:run` 写这份产物的标签：

```bash
sqlite3 tmp/bench/prof.db -cmd ".parameter set :run base" -cmd ".parameter set :file tmp/bench/base.cpuprofile" < tmp/bench/load.sql
sqlite3 tmp/bench/prof.db -cmd ".parameter set :run after" -cmd ".parameter set :file tmp/bench/after.cpuprofile" < tmp/bench/load.sql
```

按函数比较自身耗时：

```sql
WITH self AS (
  SELECT n.run, n.fn, n.url, n.line, sum(s.dt_us) / 1000.0 AS ms
  FROM samples s JOIN nodes n ON n.run = s.run AND n.id = s.node_id
  GROUP BY n.run, n.fn, n.url, n.line
)
SELECT coalesce(b.fn, a.fn) AS fn, coalesce(b.url, a.url) AS url, coalesce(b.line, a.line) AS line,
       round(coalesce(b.ms, 0), 1) AS base_ms, round(coalesce(a.ms, 0), 1) AS after_ms,
       round(coalesce(a.ms, 0) - coalesce(b.ms, 0), 1) AS delta_ms
FROM (SELECT * FROM self WHERE run = 'base') b
FULL OUTER JOIN (SELECT * FROM self WHERE run = 'after') a
  ON a.fn = b.fn AND a.url IS b.url AND a.line = b.line
ORDER BY abs(delta_ms) DESC LIMIT 20;
```

函数名为空的行是匿名函数，按 `url` 与 `line` 对回源码。

其他产物：

- `xctrace export` 输出 XML，元素之间用 `id` 与 `ref` 属性互相引用，同一个调用栈只完整写一次。入库需要一个解析脚本，用 `uv run python -I <脚本>` 运行，脚本用标准库 `xml.etree.ElementTree` 解析并写入 `sqlite3`。本技能没有提供现成脚本，写好后先用一份小 trace 核对行数与采样数一致。
- cProfile 的 `.prof` 用标准库 `pstats` 读取后写入 `sqlite3`，同样没有现成脚本。
- 其他 JSON 产物（例如 hyperfine 的 `--export-json`）用 `json_each` 或 `jq` 取出需要的字段再入库。

## 排查模式

1. **测基线。** 写下症状、复现场景和用户说的"慢"指什么。按 benchmark-checklist 的"运行之前"一节准备，测出基线数字，再在另一次运行中抓一份 trace 或 profile。基线和之后的每个数字都按 benchmark-checklist 审查。
2. **读 trace 形成假设。** 把热点对回源码，每个假设指向一个具体机制。没有实际运行过，不宣称任何性能上限。
3. **按成本从低到高尝试。** 依次考虑：
   1. 不做：结果没人使用的工作直接删掉，不是把它变便宜。
   2. 做了，但不重复做：缓存或复用已有结果。
   3. 少做：减少数据量、调用次数或精度。
   4. 晚做：推迟到真正需要的时候。
   5. 趁用户不注意时做：移到空闲时间、后台或预取。
   6. 并发做。
   7. 做得更便宜：换算法、换数据结构、换实现。

   前面某一条已经达到目标就停，不继续往后做。
4. **一次验证一个尝试。** 每个尝试验证完再试下一个，不叠加未验证的改动。实现可以交给子代理，diff 由你审查，测量由你执行。修复后再抓一份 trace。
5. **比对产物。** 按上一节把前后产物转入 sqlite 比对。结论为"无法判定"，或者测到的不是用户报告的那个界面、命令或接口，都不算通过，要在报告中标出来。
6. **报告。** 给出基线数字、修复后数字、差值和产物位置，数字按 benchmark-checklist 的报告格式写。需要写 PR 描述时，用 branch-brief 技能的 PR 描述变体，验证一节只放一个主要数字，其余数据放在 `tmp/bench/` 的记录文件中。

## 迭代模式

### 开始之前

1. **确定工作负载。** 跟踪目标代码，列出能改变结果的工作负载维度，例如数据规模、历史数据量、状态、并发度，选出一个能复现用户抱怨的场景。没有场景能复现时，先修复现，不开始迭代。
2. **写下停止条件。** 确定一个指标、哪个方向算更好，以及一个可检查的停止条件。停止条件必须同时包含目标值和最少尝试次数，防止早期一次侥幸的结果提前结束迭代，例如"比基线至少好 50%，且至少尝试 10 次"。用户给了数字就用用户的，否则用 AskUserQuestion 与用户商定。
3. **搭建并冻结测量 harness。**
   - 用几种对比鲜明的真实负载运行，确认目标场景能复现症状，较轻的场景按预期与它拉开差距。区分不出来时，修改负载或指标。
   - 让 harness 输出错误数和完成的工作量，例如处理的行数、成功的请求数。
   - 冻结前按 benchmark-checklist 审查。冻结后用一条可重复的命令输出指标，每次取 N 次运行的中位数，N 要足以压过噪声。
   - 冻结后不修改 harness、负载、指标和回归门槛。确实必须修改时，此前所有结果作废，重新测基线，并在记录中写明原因。
4. **记录基线。** 任何改动之前，记下基线指标，并跑通一次回归门槛，即迭代中必须一直通过的测试。

### 记录

在当前工作目录的 `tmp/perf-<任务名>/progress.md` 中写下停止条件、基线、harness 命令、回归门槛命令、已完成的尝试范围和剩余待试的假设清单，每次尝试结束后更新。该目录不进入 git，用 `git check-ignore -q` 确认。

同一目录下维护 `attempts.tsv`，每次尝试一行，表头为 `id	hypothesis	change	before	after	delta	tests	verdict	note`，`verdict` 写 `kept` 或 `reverted`。

每次尝试之前先读一遍记录。

### 循环

1. **提出假设。** 每个假设基于开始之前建立的工作负载与架构认识，点名具体机制，例如"把 X 移出启动路径，因为它阻塞首屏渲染"，不写"试试加缓存"。性能指标的假设按排查模式第 3 步的成本顺序排列，只借用顺序，不借用"达到目标就停"的规则。
2. **只改一处。** 一次尝试只包含一个改动，不叠加未测量的改动。改动可以交给子代理，范围写窄，diff 由你审查。
3. **测量。** 用冻结的 harness 测改动前后，跑回归门槛。
4. **保留或回滚。** benchmark-checklist 判定为指标向更好方向变化（时间类指标即"更快"）且回归门槛通过时保留。判定为无可测差异、无法判定、变差，或回归门槛失败时，完整回滚这次改动。"也许有帮助"的改动不保留。无论保留还是回滚，都记一行。
5. **提交与回滚方式。** 用户同意提交时，每个保留的改动单独一个 commit，只暂存本次改动的文件（`git add <文件>`，不用 `-A`），回滚用 `git restore <文件>` 回到上一个 commit。用户未同意提交时，每次尝试前用 `git stash create` 记下当前工作区的检查点哈希，写入记录；输出为空表示工作区没有改动，检查点用 `HEAD`。回滚时用 `git restore --source=<检查点哈希> --worktree -- <改动的文件>`，并删除这次尝试新建的文件。

每次尝试都在检查完成之后才开始下一次。

### 平台期与停止

- 连续几次被拒时不要停。换一类假设，组合几个差一点成功的尝试，重读源码，或尝试更激进的方案。
- 正确性与简洁优先于数字。破坏行为的改进要回滚。不降低指标的简化可以保留。
- 满足停止条件，或剩余想法的收益明显低于成本时停止。不为了满足停止条件而放宽它。还有便宜的假设没试时不停止。卡住时向用户说明情况，不原地空转。

### 报告

报告指标与目标、基线到最终值及百分比变化、尝试次数（保留与回滚各多少）、每个保留的改动一行、记录文件位置，以及如果继续，下一个最值得尝试的想法。

本技能改编自 Lauren Tan 的 pstack 0.15.48 中 poteto-mode 的 perf-issue 与 hillclimb 两个 playbook，来源 https://github.com/backnotprop/pstack ，以 MIT 许可证发布，许可证全文见同目录 LICENSE。
