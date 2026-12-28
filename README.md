# LLF Superagent

> **Research prototype for reference only, not an official DeepSeek product.** This code grew out of a team's day-to-day development work, with much of the engineering done by coding agents. Treat it as research code, not production-ready software. Review and adapt it before using it in your own environment.
>
> This is the **native DeepSeek Harness 0.4 port** of the original Superagent research prototype, renamed to LLF Superagent (`llf-superagent`). It runs as a normal DSH plugin, with a React panel in DSH's main area and managed DSH Sessions for its work. It needs no separate WSL service, dedicated DSH profile, iframe launcher, DSH 0.2 installation, or patched DSH packages.

LLF Superagent (`llf-superagent`) is a proactive coding agent for one GitHub repository or for self-hosted GitLab projects, optionally also for Feishu chats. It listens for requests, applies a Policy that you write, turns authorized requests into Tickets, opens an isolated work directory for each Ticket, and works in its own DSH Session. When it is done it answers in the original conversation, for example with a pull request or GitLab merge request. A sidebar panel shows what needs a person.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** An agent that can act for a whole team can also waste a whole team's attention, so it acts only when asked or when a rule the team wrote allows it, and speaks only when someone must act or can use a result. [docs/000-philosophy.md](docs/000-philosophy.md) explains the principle and what it asks of the operator.

## Install in DSH 0.4

Requirements: **DeepSeek Harness Desktop 0.4.0-rc.1 or later in the 0.4 line**, with the experimental plugin-market bundle available, and a model provider already configured in DSH. The plugin renders on the same machine as DSH; there is no server to start by hand.

The market index in this repository still pins the published 0.3-line release. Builds from this checkout target DSH 0.4; install them from the checkout or a packed tarball until a 0.4 release is published to the index.

### From the plugin market

1. Open **Plugins** in DSH Desktop. Make sure the experimental plugin-market bundle is enabled if your profile does not show **Discover** yet; enable **Custom plugin indexes** if it is off.
2. Under **Discover**, choose **Add index source** and add:

   `https://raw.githubusercontent.com/sqlchan/llf-superagent/main/market/index.json`

3. Open the **LLF Superagent** card and choose **Install**. Keep the source confirmation that DSH shows.
4. DSH installs market bundles disabled for safety. Open **Plugins → 已安装 / Installed → LLF Superagent** and switch on **启用 LLF Superagent / Enable LLF Superagent**. All six plugin rows (the host, GitHub, GitLab and Feishu watchers, and the two agent presets) should show as running.
5. A **LLF Superagent** entry appears in the sidebar. Open it and follow [SETUP.md](SETUP.md) to connect your own GitHub account and repository.

This is the one-click route: the index points to a commit-pinned copy of this repository that includes the built plugin. No npm login is needed on the recipient's side.

If **Discover** reports that it cannot read the index, DSH could not reach `raw.githubusercontent.com`. DSH follows the `HTTP_PROXY` / `HTTPS_PROXY` environment variables rather than the operating system's proxy settings: set them in `~/.dsh/.env` (or `%USERPROFILE%\.dsh\.env` on Windows) and restart DSH, or add this jsDelivr mirror of the same index instead:

`https://cdn.jsdelivr.net/gh/sqlchan/llf-superagent@main/market/index.json`

### From a package or this checkout

From this checkout, run `pnpm install`, `pnpm build` and `pnpm pack`; the resulting `llf-superagent-0.4.0.tgz` is a complete plugin package. [GitHub Releases](https://github.com/sqlchan/llf-superagent/releases) lists published packages. In DSH Desktop use **Plugins → Add plugin** and give it the tarball's absolute path. For a non-Desktop profile, `dsh plugin --profile <name> add <tarball>` also works. For a local checkout, install the checkout directory through **Plugins → Add plugin** (DSH keeps it linked) after building.

## First run

Open **LLF Superagent** in the sidebar. The **概览 / Overview** page reports what is still missing; configure it in its **设置 / Settings** pages:

- **来源 / Sources**: your repository in `owner/name`, the GitHub CLI that runs as the agent's account, and optionally the Feishu bot's `lark-cli`, chats and direct-message behavior.
- **自建 GitLab / Self-hosted GitLab**: the instance URL, full project path (subgroups included), the `glab` CLI signed in to each instance, and the working branch. **More GitLab projects** adds further rows (instance URL, project, optional working branch), so several projects and instances share one GitLab Source. Leave GitHub's fields empty to run on GitLab alone. Workers open merge requests against the ticket's configured working branch and report them with `mr_number`; subscribed notes and the working branch's pipeline transitions come back to the ticket. See [SETUP.md](SETUP.md#self-hosted-gitlab).
- **评估 / Eval** and **策略 / Policy**: who may originate work, the admission table, rules, and whether proactive candidates are only recorded (`observe`) or may become Tickets (`auto`). The default is the safe `observe` mode. In the Eval log, every Decision's reason wraps in full, and a Decision with outbound messages can expand its complete replies, delivery statuses and recorded times.
- **执行 / Execution**: the directory root and the prepare command used to create each Ticket's work directory, worker concurrency, and a worker model if it differs from the default.
- **提示词 / Prompts**: the team prompt text that DSH Sessions follow.

[SETUP.md](SETUP.md) is the complete operator checklist: GitHub and CLI accounts, allowed lists, checkout commands for Windows PowerShell and POSIX shells, Feishu, verification and day-to-day operation. Nothing in the plugin package holds credentials: your GitHub CLI login and Feishu configuration stay in the CLIs and files that you control.

## What changed in the native port

- One DSH plugin bundle, `llf-superagent`: host services, worker and main-session presets, and the client panel all install and uninstall together. No process-wide PATH or git changes, no `iframe`, no cross-origin cookie patch.
- The worker's CLI shims and isolated git configuration are applied only around managed shell tool calls, so other DSH Sessions in the same profile keep the host's environment.
- Managed Sessions are created at their Ticket directories without adding every Ticket directory to your sidebar's Workspace list. Each Ticket's **打开 Session / Open Session** button opens its Session directly.
- GitHub requests, Feishu requests (optional), the policy gate, Tickets, worker Sessions, prompts/skills, reports and the panel retain the original behaviour. Existing dedicated-profile data from earlier (DSH 0.2) deployments is not migrated automatically; keep it aside as a backup and configure the native plugin for your accounts.
- A native self-hosted GitLab Source: `glab` login with no token kept in plugin settings, one or more configured projects and working branches, Issues and merge requests, notes and inline diff discussions, branch pipelines, reply delivery, `gitlab/` resources for workers, merge request binding, and a bundled `llf-superagent-gitlab` skill. It follows the same Policy gate and admission table as GitHub.
- Windows and POSIX are both supported for the plugin itself. On Windows the agent GitHub CLI should be an `.exe` (or a command on `PATH` that resolves to one); on POSIX a shell wrapper works as before. Feishu likewise needs a Windows-compatible `lark-cli` when DSH runs on Windows.
- Self-hosted GitLab needs `glab` signed in to each instance (`glab auth login --hostname <host>`), with at least Developer access to every project so the agent can push branches. The plugin never stores the token or sets `GITLAB_TOKEN`; worker git receives a credential helper for each configured instance. Each project's optional working branch is checked at setup, exported for its tickets as `DSH_LLF_SUPERAGENT_GITLAB_BRANCH`, and used for branch pipelines and merge request targets. TICKET environment values and `gitlab/<target>/…` resources name only the project that Ticket belongs to.

The plugin stores its database, lock, worker shims and git configuration under `~/.dsh/state/llf-superagent` by default. Set `stateDir` in the `llf-superagent` configuration row to use another absolute directory, and back that directory up before upgrades.

## Documentation

Read the numbered documents in order for the design; each builds only on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): legacy dedicated-profile deployment, reference and troubleshooting
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): adding a Source
- [Publishing](docs/PUBLISHING.md): index format, release checklist and market routes
- [Plugin installation record, 2026-12-21](docs/records/2026-12-21-plugin-install-record.md) (Chinese)
- [GitHub setup record, 2026-12-19](docs/records/2026-12-19-github-setup-record.md) (Chinese)
- [Feishu setup record, 2026-12-19](docs/records/2026-12-19-feishu-setup-record.md) (Chinese)

## Development

`pnpm check` runs the typecheck, the tests and the build. See `package.json` for the build and test scripts.

## License

[MIT](LICENSE). This port retains the original prototype's MIT license and attribution; see the source repository and its notices.
