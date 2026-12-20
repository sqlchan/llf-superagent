# LLF Superagent 的插件安装记录

记录日期：2026-12-21（Asia/Shanghai）

本文记录这台 Windows 电脑的 DSH Desktop `desktop` profile 中，LLF Superagent 插件实际是怎样安装的、现在从哪里加载、如何切换到本地源码，以及怎样验证和更新。这是当前部署的记录；运行状态以 DSH 的 **插件 → 已安装** 和 profile 配置为准。

## 1. 当前安装结果

- DSH Desktop 版本：`0.3.0-rc.4`。
- Profile：`desktop`，目录为 `C:\Users\sqlch\.dsh\profiles\desktop`。
- 插件包名和版本：`llf-superagent` `0.3.0`。
- 插件源码目录：`D:\ai\code\git\superagent`，本地分支 `native-0.3` 跟踪 `origin/main`，远端为 `https://github.com/sqlchan/llf-superagent.git`。
- Profile 的依赖：`llf-superagent = link:D:/ai/code/git/superagent`。
- Profile 的 `node_modules\llf-superagent` 是指向 `D:\ai\code\git\superagent` 的符号链接（SymbolicLink）。

因此，现在运行的是**本机源码 checkout 的链接安装**，不是从 npm 下载的包，也不是 profile 里的一份源码副本。本地 `pnpm build` 产出的 `lib` 文件就是 DSH 加载的文件；修改并重新构建、重载插件后生效。

插件运行时数据不在源码目录，而在默认状态目录：

```text
C:\Users\sqlch\.dsh\state\llf-superagent
```

其中包含 `orchestrator.sqlite`、工作目录 `work`、`worker-gitconfig` 和 `worker-bin`。切换安装方式时没有删除这个状态目录，之前的设置、Ticket、Decision 和发件箱记录都保留下来。

## 2. 最初安装：插件市场的 Git 索引

这套 profile 最初是通过 DSH 的实验性插件市场安装的。`cordis.patch.yml` 中 `plugin-market` 的索引源是：

```text
git+https://github.com/sqlchan/llf-superagent.git?path=market%2Findex.json&ref=main
```

当时市场索引中的 `llf-superagent` `0.3.0` 指向源码仓库的提交：

```text
f3d3d126805e9b42ec747187dfaeb982a33dd919
```

DSH 按该索引把插件安装到 profile 的 `node_modules\llf-superagent`，当时 profile 的依赖记录是：

```text
github:sqlchan/llf-superagent#f3d3d126805e9b42ec747187dfaeb982a33dd919
```

这是固定提交的安装副本，所以之后在 `D:\ai\code\git\superagent` 中新增、构建和提交的功能，不会自动出现在这份已安装副本里。

## 3. 切换到本地源码链接

2026-12-19 晚，为了给评估列表增加「查看回复」入口并立即在当前 DSH 中看到实际效果，把 profile 中的插件从 Git 固定副本切换为本机源码链接：

1. 在源码目录完成构建：`pnpm typecheck`、`pnpm test`、`pnpm build`。
2. 通过 DSH 插件管理先移除旧的 `llf-superagent` bundle，再以本地目录 `D:\ai\code\git\superagent` 安装。本次实际使用的管理操作是 `plugin_manager` 的 `remove_bundle`（target `llf-superagent`）和 `install_bundle`（target `D:\ai\code\git\superagent`）；图形界面对应 **插件 → 添加插件 / Add plugin** 选择本地 checkout。
3. DSH 返回 `application: applied`。包管理器输出把 `llf-superagent 0.3.0` 链接到 `D:\ai\code\git\superagent`，profile 依赖变成 `link:D:/ai/code/git/superagent`。
4. 打开侧栏的 **LLF Superagent → 评估 → 全部**，确认新界面生效，并且原有配置、Decision 和回复记录仍在。

这次切换改变的是插件代码的安装位置和更新方式；GitHub、飞书、策略、执行器和提示词配置都保存在状态库中，没有被重置。

## 4. 在另一台机器上安装

### 方式一：插件市场

适合只需要已发布版本的用户。按 [README.md](../../README.md#install-in-dsh-03) 在 **插件 → Discover** 添加索引源，安装 **LLF Superagent**，再到 **已安装** 打开启用开关即可。当前市场索引固定的是 `0.3.0` 的旧提交 `f3d3d12`，不包含 2026-12-19 之后在本机新增的改动。

### 方式二：从本地 checkout 安装

适合要继续修改或调试插件的人：

```powershell
git clone https://github.com/sqlchan/llf-superagent.git D:\ai\code\git\superagent
Set-Location D:\ai\code\git\superagent
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

然后在 DSH Desktop 的插件管理里添加 `D:\ai\code\git\superagent` 这个目录。成功后：

- 侧栏出现 **LLF Superagent**；
- profile 的依赖是 `link:<源码目录>`，`node_modules\llf-superagent` 链接到同一目录；
- 插件管理的五个条目（主插件、GitHub 来源、飞书来源、Worker 预设、主会话预设）均已加载并启用；
- 不需要另外发布 npm 包，DSH 直接加载这份源码 checkout 的 `package.json` 和构建产物。

安装后按 [SETUP.md](../../SETUP.md) 配置 GitHub、飞书和策略。GitHub 与飞书在本机的实际配置分别见 [GitHub 配置记录](2026-12-19-github-setup-record.md) 和 [飞书配置记录](2026-12-19-feishu-setup-record.md)。

## 5. 更新本地链接的插件

源码已在 `D:\ai\code\git\superagent` 中时，不需要每次重新安装：

```powershell
git -C D:\ai\code\git\superagent pull
Set-Location D:\ai\code\git\superagent
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

然后在 DSH 中重载/重新启用插件，必要时刷新页面或重启 DSH，让 Host 和客户端都加载新构建的文件。因为 profile 链接到当前目录，不要在这期间移动、改名或删除该 checkout；若改了路径，需要在插件管理里移除旧链接并按新路径重新安装。

当前 checkout 的 `lib/index.js`、`lib/client.js` 等构建产物随源码提交，`pnpm build` 会更新它们。只提交源码而不构建，链接安装仍会继续加载旧的 `lib` 文件。

## 6. 市场索引与本地链接的区别

- 本机当前使用：本地源码符号链接，随工作区构建结果更新。
- 插件市场的 `market/index.json`：仍指向 `0.3.0` 的提交 `f3d3d12`；其他人通过市场安装时拿到的是该固定提交的副本，不会自动获得本地新增功能。
- 要把本地改动发布给市场用户，需要另行提升版本或更新索引中的发布提交并验证，见 [docs/PUBLISHING.md](../PUBLISHING.md)；仅 `git push` 不会更新已安装用户手里的旧副本，也不会自动更新索引中固定的提交。

## 7. 安装相关文件与验证

| 项目 | 路径或值 |
| --- | --- |
| 插件源码 | `D:\ai\code\git\superagent` |
| Profile 包清单 | `C:\Users\sqlch\.dsh\profiles\desktop\package.json` |
| Profile 的插件入口 | `C:\Users\sqlch\.dsh\profiles\desktop\node_modules\llf-superagent`（符号链接到源码） |
| 插件状态目录 | `C:\Users\sqlch\.dsh\state\llf-superagent` |
| DSH 插件市场配置 | Profile 的 `cordis.patch.yml` 中 `plugin-market` 的 Git 索引 |
| 市场索引 | 本仓库 `market\index.json`，版本 `0.3.0`，提交 `f3d3d12` |
| 验证命令 | `pnpm typecheck`、`pnpm test`、`pnpm build` |

验证记录：链接切换后 DSH 返回 `application: applied`；实际打开 **评估 → 全部** 能看到「查看回复（1）」入口，展开后显示完整回复、发送状态和类型；之后本地提交的界面改动也能通过同一链接生效。测试时全量结果为 1172 通过、30 跳过（另有 1 个测试文件因环境条件跳过）。
