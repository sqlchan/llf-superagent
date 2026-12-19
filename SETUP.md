# Native DSH 0.3 setup

This is the operator checklist for the native LLF Superagent plugin. It installs into the DSH profile you already use; there is no separate Web service, WSL distribution, dedicated profile or iframe. A coding agent can carry out the steps with you, but never ask for a password, token or app secret in chat: those belong in the CLIs' own login/secret prompts.

## 1. Install

Install the plugin from the market index in [README.md](README.md#install-in-dsh-03), or from a tarball/checkout through **Plugins → Add plugin**. After installing from Discover, open **Plugins → 已安装 → LLF Superagent** and switch on **启用 LLF Superagent**; DSH's market install leaves a bundle disabled until that switch is turned on, and all five rows should then show as running. Refresh or reopen DSH if the new sidebar entry does not appear, then open **LLF Superagent**.

The panel reports what is still missing. Everything below is edited in **LLF Superagent → 设置 / Settings** and saved there, except the CLI logins and the Feishu app setup, which stay in your terminal and the CLIs.

## 2. GitHub account and repository

The agent comments, pushes branches and opens pull requests through a GitHub CLI login. Use that CLI's normal sign-in flow; the plugin does not store the token.

1. Install GitHub CLI 2.48 or newer, sign it in, and check `gh api user --jq .login`. On Windows the CLI must be a native executable (`.exe`) or a command on `PATH` that resolves to one. On POSIX, a shell wrapper can select a dedicated account and configuration directory; the **Agent GitHub CLI** field accepts a command name or an absolute path.
2. The account needs read and push access to the target repository. It may be a dedicated bot account rather than your personal account; if you use a wrapper, make sure it works when invoked with arguments from DSH's environment.
3. In **设置 → 来源 → GitHub**, enter the repository as `owner/name` and the **Agent GitHub CLI** (for example `gh`, or `C:\Program Files\GitHub CLI\gh.exe`). Keep the repository on github.com; GitHub Enterprise Server is not supported by this prototype. Save. The setup probe signs in as the CLI, checks repository access/push permission and writes the worker's CLI shims and isolated git configuration.

Saving a changed account or repository runs the setup probe again and reloads the orchestrator. A failed probe is shown in plain language on the Overview and in the save response; fix the named account/CLI issue and save or choose **重新检查 / Check again**.

## 3. Who may ask for work

Go to **设置 → 策略 / Policy**.

- Add each GitHub login that may initiate work to the GitHub **allowed** list. Start narrow: only the people or bot accounts that should be able to spend your model budget and write to the repository.
- The GitHub **admission** table decides whether an allowed-but-not-mentioning request, an unlisted mention, or an unlisted unaddressed event is ignored, inferred, or handled explicitly. The normal route for a person is an @-mention from an allowed login.
- The default rules are **Copy fixes** and **Visual fixes**. Edit their instructions to match the work you want LLF Superagent to accept, or add rules for other work.
- **评估模式 / Eval mode** defaults to `observe`: proposals are recorded but no Ticket or worker starts. Set it to `auto` when you want accepted requests to run automatically. You can also leave it on `observe` and use the evaluator/manual decisions to learn what it would accept first.

## 4. Execution directory and prepare command

Go to **设置 → 执行 / Execution**. Set `maxWorkers` (1–3 is a sensible starting point), an optional worker model, the directory root (empty means `<stateDir>/work`), and the **prepare command** that creates one work directory per Ticket. The directory root and prepare command must use paths and syntax of the machine running DSH.

A simple prepare command clones the repository into the Ticket's directory. Use this on Windows (the plugin runs prepare commands with PowerShell):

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

On macOS or Linux the same idea with a POSIX shell is:

```sh
git clone --quiet "https://github.com/$DSH_LLF_SUPERAGENT_GITHUB_REPOSITORY.git" "$DSH_LLF_SUPERAGENT_DIR" &&
if [ -n "${DSH_LLF_SUPERAGENT_GITHUB_PR_HEAD:-}" ]; then
  git -C "$DSH_LLF_SUPERAGENT_DIR" fetch --quiet origin "$DSH_LLF_SUPERAGENT_GITHUB_PR_HEAD" &&
  git -C "$DSH_LLF_SUPERAGENT_DIR" checkout --quiet --detach FETCH_HEAD
fi
```

The prepare command runs once when a Ticket's directory is created; a later retry or follow-up reuses that directory. Available variables include `DSH_LLF_SUPERAGENT_DIR` (this Ticket's directory), `DSH_LLF_SUPERAGENT_NAME`, `DSH_LLF_SUPERAGENT_TICKET`, `DSH_LLF_SUPERAGENT_GITHUB_REPOSITORY`, `DSH_LLF_SUPERAGENT_GITHUB_ACCOUNT`, `DSH_LLF_SUPERAGENT_GITHUB_NUMBER`, and `DSH_LLF_SUPERAGENT_GITHUB_PR_HEAD` (the PR head ref, when the trigger is a pull request). Use a worktree-based prepare command for a large existing local clone; the original POSIX example remains in the Settings section of [docs/006-deployment.md](docs/006-deployment.md).

The worker inherits the configured `gh` (and, when configured, `lark-cli`) as `gh`/`lark-cli`, with `GH_TOKEN` and `GITHUB_TOKEN` removed and git using its own configuration. Git commit identity is deliberately not set: the worker prompt tells the agent to commit under the GitHub account identity, and to follow any author named in the Delivery requirements prompt section.

## 5. Prompts and delivery

Use **设置 → 提示词 / Prompts** to tailor the prompt sections. The defaults explain communication, Ticket scope, and pull-request delivery; adjust the Delivery requirements section to your team's review/merge policy and commit identity. Changes are revisioned and apply without restart. The **系统提示 / Prompts** panel also shows which skills are bundled and which sections may be overridden.

## 6. Optional Feishu

The Feishu Source is visible in **设置 → 来源** and stays inactive until you configure a bot CLI. It needs `lark-cli` (tested with 1.0.90), a Feishu/Lark app with a bot, and a separate `lark-cli` configuration restricted to the bot identity (strict mode `bot`). Follow [Feishu bot (optional)](docs/006-deployment.md#feishu-bot-optional) in the deployment guide; on Windows use a native `lark-cli` executable that DSH can start directly. After configuring the bot, enter its command or absolute path in the Feishu Source, choose chats and direct-message behavior, save, and check that setup no longer reports a Feishu problem. Feishu enriches triggers with chat/thread context and can sync the allowed list from chat membership.

## 7. Verify

1. Open **LLF Superagent** in the sidebar. The Overview should show no setup problem, the GitHub Source should be *ready*, and the executor should show *ready*.
2. Create an issue or comment in the repository from an allowed account that mentions the agent's GitHub login, for example:

   `@your-agent-account Please correct the typo in README.md and open a pull request.`

   The watcher picks it up within about a minute (startup polling may take a little longer). The Ticket appears on the Overview and in **执行 / Execution**.
3. Open a Ticket to see its authorization, Trigger, Decision, assignments, reports and the **打开 Session / Open Session** button. The worker's Session has only the work tools and runs at its Ticket directory. When it reports ready, review the pull request or reply.
4. To follow up, comment on the issue/PR thread or open the worker Session and write to it. A Ticket that has ended can be resumed by an allowed follow-up or retried from its page.
5. Use **停止 / Stop** on a Ticket to stop its background work and end that Ticket's current authority. It does not delete the Session or directory.

## 8. Operation, data and recovery

- **State:** `~/.dsh/state/llf-superagent` by default (SQLite database, lock, worker shims, worker git config). Back it up before upgrades. Change `stateDir` only through the plugin configuration row; it is an absolute path and takes effect on reload.
- **Credentials:** the plugin package contains none. GitHub and Feishu logins/configs live in the CLIs. Worker shells do not inherit your ambient `GH_TOKEN`/`GITHUB_TOKEN` or repository-location variables.
- **Stop / update:** disable or remove the bundle in **Plugins**; remove the state directory separately if you also want to delete local history. Restarting DSH is safe: Tickets and their Session history persist. A Ticket that was mid-work resumes after a restart.
- **Permissions and trust:** worker Sessions run as your OS user with full tool access to their directory and the machine. The Policy rule, allowed lists, and prompt rules are guardrails, not an OS sandbox. Do not point it at credentials you would not let an agent read.
- **Model use:** the main Session evaluates/coordinates and each worker runs its own Session; both consume the DSH model configured for the profile (or the role model you choose in Execution/Eval). Watch usage on your provider plan.
- **Not migrated from the legacy DSH 0.2 deployment:** the old dedicated WSL profile and its SQLite data are separate. Do not point the native plugin at an old state directory whose account CLI paths belong to WSL; configure the native plugin with paths on the DSH host instead.

For the concepts behind admission, Tickets, reports and the panel, read [docs/000-philosophy.md](docs/000-philosophy.md) through [docs/005-panel.md](docs/005-panel.md); [docs/007-architecture.md](docs/007-architecture.md) describes the implementation. [docs/006-deployment.md](docs/006-deployment.md) is retained for the earlier dedicated-profile deployment and for its detailed account/troubleshooting notes.
