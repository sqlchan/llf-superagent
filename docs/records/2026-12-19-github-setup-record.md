# LLF Superagent 的 GitHub（git 仓库）配置记录

记录日期：2026-12-19（Asia/Shanghai）

这是本机当前部署的配置快照，用于理解这套 LLF Superagent 是怎样接入 GitHub、如何接单并让 Worker 操作 Git 的。设置之后可能继续变化；实时值以插件状态库中的最新 `settings-version` 和界面为准。本记录不包含任何 token 或密钥。

## 1. 两个仓库的区别

- **插件自身的源码仓库**：本机 `D:\ai\code\git\superagent`，远端 `sqlchan/llf-superagent`。界面改动、测试和构建在这里进行。
- **被监听并修改的业务仓库**：`sqlchan/dsh-hiklink-im-analysis`，即 GitHub 来源配置中的 `repository`。Issue 来自它，Worker 也向它提交 PR。
- 当前 desktop profile 以 `link:D:/ai/code/git/superagent` 链接安装本地插件，所以本地构建并重载后立即生效。安装方式和切换过程见 [插件安装记录](2026-12-21-plugin-install-record.md)。

## 2. GitHub 来源设置

保存的 `sources.github` 配置（设置版本 revision 11）：

| 设置 | 当前值 | 作用 |
| --- | --- | --- |
| 启用 | `true` | GitHub 来源运行 |
| 监听的仓库 | `sqlchan/dsh-hiklink-im-analysis` | 只处理该仓库 |
| 智能体的 GitHub CLI | `C:\Program Files\GitHub CLI\gh.exe` | 来源和 Worker 调用的 GitHub CLI |
| 轮询间隔 | `60` 秒 | 约每分钟检查一次 |
| 连续失败几次后报异常 | `3` | 偶发单次网络失败不立即报健康异常 |
| 接收仓库里的新 Issue | `true`（`observeIssues`） | 没 @ 机器人的新 Issue 也进入候选 |
| 接收仓库里的新 PR | `true`（`observePulls`） | 仓库中新的 PR 也进入候选 |
| 接收仓库里的评论 | `true`（`observeComments`） | Issue/PR 普通评论和代码评审评论也会检查 |
| 接收默认分支的 CI | `true`（`observeCi`） | 默认分支 CI 失败与恢复产生触发 |

只依赖通知时，主要是 @ 智能体、分配给智能体或智能体参与的通知。四个开关打开后，还会按仓库范围轮询新事件；仓库级监听从开关打开时开始，不回溯更早的历史。当前 Issues 流从本地时间约 17:31:55 开始读取，所以更早的 #1、#2 没有被补读；之后的 #3 正常进入流程。

## 3. 账号与权限

### 智能体账号：`sqlchan`

- Windows 的 `gh` 已登录 `sqlchan`，令牌存在系统凭据管理器（keyring）中。
- 令牌具有 `repo`、`read:org`、`gist`、`workflow` 权限。
- 它是业务仓库的拥有者，有推送权限。
- 读取 Issue/PR、发确认与完成评论、推送分支、创建 PR 都以 `sqlchan` 身份进行。
- 提交作者使用该账号的 GitHub noreply 邮箱：`43487397+sqlchan@users.noreply.github.com`。

### 允许发起工作的账号：`sqlchan416`

- 策略的允许名单里只有 `sqlchan416`。
- 这里保存的是授权身份，不是另一份登录凭据；实际执行仍使用智能体账号 `sqlchan` 的 gh 登录。
- 名单里的账号明确 @ 机器人时，才会作为“明确请求”直接接单。

由此产生的规则：

- 用 `sqlchan` 自己发 Issue 没反应，是因为插件会跳过智能体自身账号创建的 Issue 和评论，避免自问自答；只把 `sqlchan` 加进允许名单并不能解决。
- 用 `sqlchan416` 发 Issue 并 @ `sqlchan` 才能触发明确请求，例如 Issue #3 → PR #4。

## 4. 策略与评估

### GitHub 策略

- 允许发起工作的账号：`sqlchan416`。
- 机器人名单：空，没有额外允许 bot 评论成为候选。
- `admission`：空对象，没有按 GitHub 范围覆盖默认准入规则。
- 默认准入效果：
  - 名单内的人明确 @ 智能体 → 明确请求，任何接受模式下都可接单。
  - 名单内的人没有 @ → 推断候选。
  - 名单外的人 @ 智能体 → 默认忽略。
  - 无关机器人的评论 → 默认忽略。

### 评估设置

- 接单模式：`observe`（仅观察）。
- 评估超时：`120` 秒。
- 评估模型：`null`，使用 DSH 默认模型。
- `observe` 下，明确请求仍可正常接单；推断候选可以被记录和评估，即使判断为“本会接单”也不会自动创建 Ticket。
- 推断候选要自动接单，需要切到 `auto` 并满足相应规则。普通闲聊的直接回答不属于自动创建工单。

当前启用的规则（默认）：

- `Copy fixes`：明确的错别字、措辞、标点、现有翻译修正。
- `Visual fixes`：目标明确或已有客观标准的局部间距、对齐、溢出、样式修复。

## 5. 执行配置

- Worker 并发上限：`3`。
- Worker 模型：`null`，继承 profile 默认模型。
- 执行目录：空，Ticket 默认放在 `C:\Users\sqlch\.dsh\state\llf-superagent\work\<ticket-name>\`。
- 禁止的命令：空列表（未额外禁止）。

### prepare command

```powershell
git clone --quiet "https://github.com/$env:DSH_LLF_SUPERAGENT_GITHUB_REPOSITORY.git" "$env:DSH_LLF_SUPERAGENT_DIR"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($env:DSH_LLF_SUPERAGENT_GITHUB_PR_HEAD) {
  git -C "$env:DSH_LLF_SUPERAGENT_DIR" fetch --quiet origin $env:DSH_LLF_SUPERAGENT_GITHUB_PR_HEAD
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  git -C "$env:DSH_LLF_SUPERAGENT_DIR" checkout --quiet --detach FETCH_HEAD
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
```

作用：

- 每个 Ticket 使用独立目录，避免多个 Worker 共用工作区。
- Issue 发起的工单直接克隆默认分支。
- PR 发起的工单会取 `refs/pull/<编号>/head`，再以 detached HEAD 检出。
- 每条 git 命令都检查 `$LASTEXITCODE`，prepare 失败时 Worker 不启动，执行记录为失败。
- 例如之前 `Failed to connect to github.com port 443 ...` 是 prepare 克隆时的网络问题，网络恢复后重试成功。

## 6. Worker 如何修改并提交

Worker 的常规流程：

1. 读取原始 Issue 和仓库约束（如 `AGENTS.md`）。
2. 在 Ticket 目录修改代码。
3. 执行适用的验证。
4. 创建工单分支，例如 `agent/add-readme-212beb754799`。
5. 以 `sqlchan` 及其 noreply 邮箱作为作者提交。
6. 推送分支，用 `gh` 创建 PR，向插件报告 PR 编号和链接。
7. 插件把 PR 绑定到 Ticket，继续跟踪评审和 CI。

## 7. Worker 专用的 Git 配置

插件每次启动会写：

`C:\Users\sqlch\.dsh\state\llf-superagent\worker-gitconfig`

内容包括：

- `[user] useConfigOnly = true`：不允许 Git 自动猜提交身份，必须按提示词指定作者。
- 清空通用 credential helper，仅对 `https://github.com` 使用 `'C:/Program Files/GitHub CLI/gh.exe' auth git-credential`。
- `git@github.com:` 和 `ssh://git@github.com/` 重写为 `https://github.com/`。
- Git LFS 的 clean、smudge、process filter。
- Worker 环境用 `GIT_CONFIG_GLOBAL` 指向这份文件，并设置 `GIT_CONFIG_NOSYSTEM=1`。
- 清除宿主环境里的 GitHub token、Git 仓库定位变量、交互式提示等。

影响：

- Worker 的 git push 实际使用 `sqlchan` 的 gh 凭据。
- 修改普通 `~/.gitconfig` 不会改变 Worker。
- Worker 的 Git 默认不读取 Windows 系统代理。此前做过带 `-c http.proxy=...` 的推送或使用 `gh api` 绕过直连失败，只是临时处理，不是当前生成的 worker-gitconfig 中的持久配置。
- 智能体和 Worker 仍以当前 Windows 用户身份运行，不是隔离的 OS 账号；这是插件文档写明的边界。

## 8. 一次完整流程

```text
GitHub Issue / PR / 评论
        │
        ▼
GitHub Source 约每 60 秒用 gh 轮询
        │ 生成 Trigger：来源、作者、编号、文本、是否 @
        ▼
策略 Gate
        │ 检查来源范围、允许账号、是否 @、推断候选规则
        ▼
主 Session 评估 / 路由
        │ 接单则创建 Ticket，并可发确认评论
        ▼
Executor 准备独立目录并执行 prepare
        │
        ▼
Worker Session 修改、验证、提交、推送、创建 PR
        │
        ▼
插件记录 PR、轮询评审和 CI、把结果评论回原 Issue 或飞书
        │
        ▼
没有配置自动合并 CLI，由人审阅并合并 PR
```

成功例子：Issue #3 → Ticket → Worker → PR #4；Issue #9 → PR #10。当前没有开启自动合并，Worker 的职责是交付可审阅的 PR。

## 9. 常见边界

- 智能体自己账号 `sqlchan` 发的 Issue/评论不触发；需要由 `sqlchan416` 发起。
- `observeIssues` 等仓库级监听不回溯开启前的旧 Issue，所以最早由 `sqlchan416` 提交的 #1、#2 没有自动回复，#3 在监听生效之后才成功。
- `observe` 只限制推断候选不能自动接单，不阻止主会话直接回答简单闲聊。
- 目前 Git 没有配置本地代理；直连 GitHub 抖动时 `prepare` 可能失败，恢复后重试可成功。
