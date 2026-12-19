# LLF Superagent 的飞书来源配置记录

记录日期：2026-12-19（Asia/Shanghai）

这是本机当前部署的飞书接入配置快照，说明飞书机器人如何接入 LLF Superagent、哪些消息会进入候选、如何回复，以及经飞书发起的任务如何落到 GitHub PR。设置之后可能继续变化；实时值以插件界面的「设置 → 来源 → 飞书」和状态库的最新 `settings-version` 为准。本记录不包含 app secret、token 或密钥。

配套的 GitHub 配置见 [2026-12-19-github-setup-record.md](2026-12-19-github-setup-record.md)。

## 1. 飞书接入在整体中的位置

飞书和 GitHub 都是同一个 LLF Superagent 的“来源（Source）”。不同之处是：

- GitHub 来源同时是 Worker 修改代码、提交分支和开 PR 的地方。
- 飞书来源是人发起请求、接收确认和结果回复的聊天渠道。
- 飞书发起的任务如果涉及改代码，Executor 仍会使用 GitHub 的凭据和业务仓库 `sqlchan/dsh-hiklink-im-analysis`，克隆到独立 Ticket 目录，由 Worker 改代码、提交并开 PR，再把结果回复到飞书原消息的线程里。

业务仓库、评估模式、并发数等和 GitHub 共用，详见配套记录；本文只讲飞书。

## 2. 机器人本身

- Windows 本机安装的 CLI：`C:\Users\sqlch\AppData\Local\Programs\lark-cli\lark-cli.exe`，版本 `1.0.90`。
- 使用已有的飞书自建应用，App ID：`cli_abacb80ba7b8dcda`。
- 品牌/域名：飞书（`feishu`，`https://open.feishu.cn`）。
- 机器人名称：`dsh-superagent`。
- 机器人 open_id：`ou_69943477a5fef6938a5791836d43c3b0`。
- `lark-cli auth status` 显示机器人身份 `ready`；用户身份为 `missing`（没有以个人用户登录）。
- `lark-cli config strict-mode`：`bot (source: global)`。

这表示 CLI 只能以机器人身份调用接口，Worker 也无法借它冒充操作人的飞书用户身份。机器人配置由 lark-cli 自己保存，应用凭据不在 LLF Superagent 的设置或状态库中；本文不记录凭据内容。

## 3. 飞书来源设置

当前保存的 `sources.feishu`（设置版本 revision 11）：

| 设置 | 当前值 | 作用 |
| --- | --- | --- |
| 启用 | `true` | 启动飞书事件消费、历史补收和线程轮询 |
| 机器人的 lark-cli | `C:\Users\sqlch\AppData\Local\Programs\lark-cli\lark-cli.exe` | 收消息、读历史、查群成员、发回复都通过它 |
| 每页消息数 `readPageSize` | `20` | 读取线程、上下文等飞书消息时每页的大小 |
| 原消息链接时限 `linkTimeoutMs` | `5000` 毫秒 | 获取消息 AppLink 最多等 5 秒，超时则直接用已有消息信息 |
| 接收的群 | `oc_7838be28fe4f34370698ed480a44d686`，群名「缠论机器人」，`listen: "all"` | 这个群收到的非机器人消息都会成为候选或上下文 |
| 接收私聊 `directMessages` | `true` | 允许接收私聊 |
| 其他群 `otherChats` | `none` | 不在名单里的群完全不接收 |

关于群「缠论机器人」的 `listen`：

- 最初配置为 `mentions`（仅 @）：群里没有 @ 机器人的消息不会正常进入回复流程，之前只作为触发日志/上下文出现，决策理由为 `no_mention`。
- 2026-12-19 19:48:54 左右改为 `all`（全部消息）。
- 改为 `all` 后，没有 @ 的消息也会成为推断候选，进入评估，由主 Session 判断直接回答、忽略，或者（在更积极的模式下）能否接单。
- 无论如何，机器人自己发出的消息会被忽略，避免自问自答。

`otherChats: none` 意味着机器人即使被邀请进其他群，也不会读取或回复其他群；只有这里列出的群和私聊会进入来源范围。

## 4. 接收哪些消息

### 主路径：实时事件

飞书来源启动一个子进程：

```text
lark-cli.exe event consume im.message.receive_v1 --as bot
```

它消费飞书机器人收到的 `im.message.receive_v1` 消息事件。插件把消息整理成 Trigger，包含：

- 消息 ID、群 ID、是否私聊；
- 发送者 open_id、是否人类；
- 文本（把飞书的 @占位符还原成真实名字）；
- 是否明确 @ 了机器人（`mentions` 中出现机器人 open_id 或 App ID）；
- 是否在话题线程中、root/parent 消息、时间等。

此外，它会：

- 每分钟刷新机器人加入的群名称（当前记录到「缠论机器人」）。
- 对配置的群和已知私聊做历史补收：从保存的游标向后读取聊天记录，防止事件漏收。当前这个群的补收游标保存在 `feishu-history:<chat_id>`。
- 每分钟轮询已订阅工单的线程，补收实时事件漏掉的话题回复。
- 通过历史读取已接受的群消息/线程消息补齐上下文，供评估和 Worker 使用。

因此同一消息可能从实时事件、历史补收或线程轮询进入，但 Trigger 使用消息 ID 生成稳定 ID，重复读取不会产生重复处理。

### 消息类型与读取

- 支持富文本消息、图片、卡片、合并转发等；读取时会替换成可理解的文本/标记，图片评估时可下载读取。
- 机器人回复是话题内回复，保留在原消息的线程中。
- 取不到原消息 AppLink 时回退到群聊链接，不阻断处理。

## 5. 飞书策略（允许谁、什么算明确请求）

当前 `policy.sources.feishu`：

- 允许发起工作的用户只有一人：
  - 名字：`sqlchan`
  - open_id：`ou_b4cfe3a9f315b82b1b6310c34ced3d35`
- `syncChat` 设置为同一个群 `oc_7838be28fe4f34370698ed480a44d686`。
  - 插件启动和点击「立即同步」时，会用这个群的成员同步允许名单：新成员加入，离开者移除，名字取群里的名字。
  - 所以以后更换群成员并同步，可能改变可发起工作的人；当前名单只有 `sqlchan`。
- 机器人列表 `bots`：未配置，即没有额外把某个飞书机器人加入可成为候选的名单。
- `admission` 准入表覆盖值：
  - 群 `oc_...686`：`unlistedAddressed = inferred`，`unlistedUnaddressed = inferred`。
  - 私聊 `direct`：`unlistedAddressed = inferred`。

含义：

- 名单内的 `sqlchan` 在群里 **@dsh-superagent** → 明确请求（`explicit`），任何模式下都可直接接单/路由。
- 名单内的 `sqlchan` 私聊机器人，不需要 @ → 飞书私聊本身就是直接对机器人说话，属于明确请求。
- 名单内的 `sqlchan` 在群里没 @ 机器人（现在 listen=all）→ 推断候选（`inferred`）。
- 其他未加入名单的群成员在群里 @ 或没 @、私聊 @ → 当前准入表把他们作为推断候选（`inferred`），不是明确请求。
- 无关机器人 → 没在 bots 名单中，不会成为候选。
- 不在配置里的其他群 → 不接收。

## 6. 评估模式带来的实际效果

飞书来源共用全局的 Eval 设置：

- 模式：`observe`（仅观察）
- 超时：120 秒
- 模型：继承默认

对飞书的影响：

- **明确请求仍然可以接单**：例如 `sqlchan` 在群里 @ 机器人要求做实际修改，可以进入 Ticket。
- **推断候选只评估、不自动接单**：没有 @ 的消息，或名单外成员的消息，即使被判断为“本会接单”，也只记录，不创建 Ticket。
- **主 Session 可以直接回答简单闲聊**：这不要求模式变 `auto`，也不会创建 Ticket。回答后决策常显示为「忽略」，原因是主会话判断这只是闲聊、无需工单，但会发回复；`忽略` 在这里表示不接工单，不是没回复。
- 如果希望不 @ 的消息也能自动变成修改任务，需要 `auto` 模式并配置匹配的规则；目前默认规则是 Copy fixes 和 Visual fixes，只针对小范围文案/视觉类推断工作，不覆盖所有闲聊。
- 如果不想让不 @ 的群消息成为候选，把群接收方式改回 `mentions`（仅 @）。

## 7. 实际回复机制

出站消息先写入插件的 Outbox，再由飞书渠道发送。发送使用：

```text
lark-cli im +messages-reply
  --message-id <触发消息的 message_id>
  --markdown <回复内容>
  --reply-in-thread
  --idempotency-key <outbox 消息 ID>
```

特点：

- 回复发到原消息所在的话题线程中。
- Markdown 会由 lark-cli 转成飞书富文本。
- 用 Outbox 消息 ID 作幂等键，网络重试不会无线重复发送。
- 飞书 IM 回复默认有 100 词硬上限（中文按分词计数）；超长技术细节应放报告/PR，聊天里只发简短结果。
- 状态有 `pending`、`sent`、`dropped`。原消息被撤回/找不到（飞书错误 230011 等）或来源不再接收该对话时会永久丢弃并记录原因。
- 新版本界面可在「评估 → 全部」点复制图标复制完整决策理由，也可展开「查看回复」看完整出站文本、发送状态和记录的发送时间。

## 8. 飞书消息进入后的几个真实例子

时间均为本地时间（Asia/Shanghai）。

### 例子 A：明确 @ 的调研问题，直接回答

- 17:37 `@dsh-superagent 今天是几号？`
- 识别为 `explicit`，因为名单内的 `sqlchan` @ 了机器人。
- 主 Session 判断只是简单问题，不建工单，并发回复：
  「今天是 2026 年 12 月 19 日，星期六。」
- 执行记录：`ignore / explicit`，理由是“直接回答，无需项目工作”。

### 例子 B：明确 @ 的实际修改请求，进入 Worker

- 17:34 在群里 @ 机器人，要求把 `docs/code-analysis.md` 第 216 行标题里的“一个容易踩的宿主约束”改为“一个需要留意的宿主约束”，其余不改，完成后开 PR。
- 识别为 `explicit`，创建 Ticket。
- Worker 走同一个 GitHub 业务仓库流程，产出 PR #5，并在飞书原线程收到 PR 就绪回复。
- 后来关闭 PR #5，插件又在该线程自动发了「PR #5 已关闭，未合并」通知。

### 例子 C：没有 @，在 listen=mentions 时期被过滤

- 17:49:11「你是什么模型」和 17:49:49「你是怎么运行的？」都没有 @。
- 当时群是 `mentions`，决策为 `ignore / inferred`，理由 `no_mention`（没有点名，来源不接收其余消息），因此当时没有回复。
- 紧接着的 @版本被识别为明确请求，并得到回答。

### 例子 D：改成 listen=all 后，不 @ 也得到直接回答

- 19:48:54 群改为「全部消息」。
- 19:49:24 无 @ 的「你是什么模型？」成为 `inferred` 候选。
- 主 Session 判断：普通闲聊，不命中规则，也不需要工单；可以直接回答。
- 决策记录为 `ignore`，理由含 `ignoredFromCard` 和 “Plain chat question … Answered directly”。
- 随后插件在群里回复：「我使用的是 DeepSeek 的 deepseek-flash 模型。」
- 没有任何 Ticket 或 Worker 创建。这是主 Session 的直接回复，不是 Worker 执行。

### 例子 E：不是每个闲聊都会回

- 之后无 @ 的「你好」同样成为推断候选，只记录为简单问候、无需回复，没有出站消息。
- 所以 `listen: all` 只决定“消息会进入候选范围”，并不保证每一条都会回答。

## 9. 权限与运行边界

- 飞书机器人 = `dsh-superagent`，和 GitHub 智能体账号 `sqlchan` 是两个独立的渠道身份；后台共享同一个主 Session、策略、Ticket、Worker。
- CLI 被限制为 strict mode `bot`，用户身份缺失，Worker 不能通过它做个人用户操作。
- 机器人需在目标群中并具备接收/发送消息和成员同步权限；当前 `listen=all` 已实际收到无 @ 的消息。
- 其他群 `otherChats:none` 不接收；私聊开启。
- Worker 的 `PATH` 最前面会被插件放进 `worker-bin/lark-cli.cmd` 包装器，因此 Worker 调用 `lark-cli` 时实际使用配置的机器人 CLI，而不是个人 lark-cli。
- Worker 可用的飞书环境变量包括 `DSH_LLF_SUPERAGENT_FEISHU_BOT`（当前为 `dsh-superagent`）和 `DSH_LLF_SUPERAGENT_FEISHU_CHAT`（飞书来源工单的群 ID）。
- 飞书里的任务若需要改仓库，仍依赖 GitHub 的凭据和网络。之前 GitHub 直连失败时，飞书任务在 prepare 阶段同样会失败；这不是飞书机器人故障。

## 10. 一句话总结

当前是「飞书机器人 `dsh-superagent`（仅 bot 身份） → 实时事件+历史补收 → 指定群全部消息和私聊 → 策略筛成明确请求/推断候选 → 主 Session 直接答或建工单 → Worker 改 GitHub 仓库 → Outbox 用 Markdown 在原消息线程回复」，允许名单当前由群成员同步得到 `sqlchan`，评估模式仍为 `observe`。
