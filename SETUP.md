# Native DSH 0.4 setup

This is the operator checklist for the native LLF Superagent plugin. It installs into the DSH profile you already use; there is no separate Web service, WSL distribution, dedicated profile or iframe. A coding agent can carry out the steps with you, but never ask for a password, token or app secret in chat: those belong in the CLIs' own login/secret prompts.

## 1. Install

Install the plugin from a tarball/checkout through **Plugins → Add plugin**, or from the market index in [README.md](README.md#install-in-dsh-04) once it lists a DSH 0.4 release. After installing from Discover, open **Plugins → 已安装 → LLF Superagent** and switch on **启用 LLF Superagent**; DSH's market install leaves a bundle disabled until that switch is turned on, and all six rows should then show as running. Refresh or reopen DSH if the new sidebar entry does not appear, then open **LLF Superagent**.

The panel reports what is still missing. Everything below is edited in **LLF Superagent → 设置 / Settings** and saved there, except the CLI logins and the Feishu app setup, which stay in your terminal and the CLIs.

## Self-hosted GitLab

The **GitLab (self-hosted)** Source is an alternative to the GitHub Source, not only a second channel. Fill its fields and leave the GitHub repository and CLI empty when GitLab is the only code host. If both code hosts have fields filled, setup checks both and both Sources poll; a broken configuration of either blocks readiness until it is fixed or cleared.

1. Install GitLab CLI (`glab`) on the machine running DSH and sign it in to your instance with its normal prompt: `glab auth login --hostname sys-gitlab.hikvision.com.cn` (replace with your host). Check `glab api user --hostname sys-gitlab.hikvision.com.cn`. Do not paste a token into a chat, the Source settings or a prompt; the plugin keeps no GitLab token and runs `glab` as its logged-in account. The account needs at least Developer access to the project so it can push branches and create merge requests.
2. Open **LLF Superagent → 设置 → 来源 → GitLab (self-hosted)** and set:
   - **GitLab instance URL**: for example `https://sys-gitlab.hikvision.com.cn` (the host, without the project path).
   - **Project**: the full project path including subgroups, for example `PBG/USTA/USTA-nlp`.
   - **Agent GitLab CLI**: `glab`, or an absolute path to the executable. On Windows it must resolve to an `.exe`.
   - **Working branch**: the branch new tickets start from, the merge request target and the branch whose pipelines are observed, for example `release_2.6.200_0831`. Leave empty to use the project's default branch.
   - **More GitLab projects / 更多 GitLab 项目**: optional rows for more projects, possibly on other GitLab instances. Each row has a project key (`a-z`, digits and dashes), the instance URL, the project path and an optional working branch (empty uses that project's default branch). They share the Agent GitLab CLI above, so log that `glab` in to every instance first (`glab auth login --hostname <host>`); saving checks each project's push access and branch and writes a credential helper for each instance. A Ticket's `DSH_LLF_SUPERAGENT_GITLAB_*` variables, `gitlab/<target>/…` resources and merge request binding belong to its own project target. When a host includes a port (`host:port`), the plugin passes it to glab calls as `GITLAB_HOST`, not `--hostname`, because glab's API flag rejects a port.
   Save. The setup probe signs in as the CLI account, checks push access (Developer or above) to the project, checks that the branch exists, writes the `glab` worker shim and the credential helper for this instance, and restarts llf-superagent.
3. In **设置 → 策略 / Policy** choose the **GitLab (self-hosted)** tab and add the GitLab usernames that may originate work. Its admission table has rows for new issues, new merge requests, comments and the working branch's pipelines. **评估模式 / Eval mode** still defaults to `observe`.
4. In **设置 → 执行 / Execution**, set the prepare command so a new ticket directory contains the project at the working branch. On Windows (PowerShell):

   ```powershell
   git clone --quiet --branch $env:DSH_LLF_SUPERAGENT_GITLAB_BRANCH "$($env:DSH_LLF_SUPERAGENT_GITLAB_URL)/$($env:DSH_LLF_SUPERAGENT_GITLAB_PROJECT).git" "$env:DSH_LLF_SUPERAGENT_DIR"
   if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   ```

   On macOS or Linux:

   ```sh
   git clone --quiet --branch "$DSH_LLF_SUPERAGENT_GITLAB_BRANCH" "$DSH_LLF_SUPERAGENT_GITLAB_URL/$DSH_LLF_SUPERAGENT_GITLAB_PROJECT.git" "$DSH_LLF_SUPERAGENT_DIR"
   ```

   The prepare command and the worker Session see `DSH_LLF_SUPERAGENT_GITLAB_URL`, `DSH_LLF_SUPERAGENT_GITLAB_HOST`, `DSH_LLF_SUPERAGENT_GITLAB_PROJECT`, `DSH_LLF_SUPERAGENT_GITLAB_BRANCH`, `DSH_LLF_SUPERAGENT_GITLAB_ACCOUNT`, `DSH_LLF_SUPERAGENT_GITLAB_COMMIT_EMAIL`, and `DSH_LLF_SUPERAGENT_GITLAB_IID` (the issue or merge request that started the ticket, when it came from GitLab).
5. The worker creates a branch `agent/<ticket name>` from the working branch, pushes over HTTPS with the isolated `glab` credential helper, opens a merge request into the working branch, and calls `orchestrator_report` with **`mr_number`** (not `pr_number`). Subscribed merge request and issue notes, inline diff comments and pipeline changes on the working branch reach the ticket; a merged or closed merge request ends it like a GitHub PR. The bundled `llf-superagent-gitlab` skill gives workers the `glab` commands and `gitlab/` resources.
6. Verify in **设置 → 部署 / Deployment** that the GitLab project, branch and agent account are shown, and in **来源 / Sources** that the GitLab Source is running. Then mention the agent's GitLab username from an allowed account in an issue, merge request or comment, for example `@agent-bot Please fix the typo in README.md and open a merge request.` The watcher polls on its interval (at least 60 seconds); the default `observe` mode records a proposal without starting a worker until you switch to `auto` or decide it in the panel.

The Source reads only the configured project. A fork merge request may be discussed, but only a merge request authored by the agent account from a branch of the configured project whose last segment is the ticket name is bound automatically. Installing `glab` and signing in is outside the plugin: `glab auth git-credential` supplies git push credentials, and setup fails with the GitLab card's error when the CLI, project, push permission or branch is missing.

## 2. GitHub account and repository

The agent comments, pushes branches and opens pull requests through a GitHub CLI login. Use that CLI's normal sign-in flow; the plugin does not store the token.

1. Install GitHub CLI 2.48 or newer, sign it in, and check `gh api user --jq .login`. On Windows the CLI must be a native executable (`.exe`) or a command on `PATH` that resolves to one. On POSIX, a shell wrapper can select a dedicated account and configuration directory; the **Agent GitHub CLI** field accepts a command name or an absolute path.
2. The account needs read and push access to the target repository. It may be a dedicated bot account rather than your personal account; if you use a wrapper, make sure it works when invoked with arguments from DSH's environment.
3. In **设置 → 来源 → GitHub**, enter the repository as `owner/name` and the **Agent GitHub CLI** (for example `gh`, or `C:\Program Files\GitHub CLI\gh.exe`). Keep the repository on github.com; GitHub Enterprise Server is not supported by this prototype. Save. The setup probe signs in as the CLI, checks repository access/push permission and writes the worker's CLI shims and isolated git configuration.

Saving a changed account or repository runs the setup probe again and reloads the orchestrator. A failed probe is shown in plain language on the Overview and in the save response; fix the named account/CLI issue and save or choose **重新检查 / Check again**.

## 3. Who may ask for work

Go to **设置 → 策略 / Policy**.

- Add each GitHub login that may initiate work to the GitHub **allowed** list. Start narrow: only the people or bot accounts that should be able to spend your model budget and write to the repository.
- For a GitLab Source, use its own **GitLab (self-hosted)** policy tab instead; GitHub and GitLab allowed lists are separate.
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
For GitLab tickets use the `DSH_LLF_SUPERAGENT_GITLAB_*` variables in the Self-hosted GitLab section instead; they are empty on tickets from other Sources.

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
- **Credentials (GitLab):** `glab` login lives in the CLI's own configuration. The plugin stores no token, strips ambient `GITLAB_TOKEN`/`GL_TOKEN` from worker shells, and only writes a `glab` command shim and git credential helper for the configured instance. Removing or changing the Source clears the helper at the next setup.
- **Stop / update:** disable or remove the bundle in **Plugins**; remove the state directory separately if you also want to delete local history. Restarting DSH is safe: Tickets and their Session history persist. A Ticket that was mid-work resumes after a restart.
- **Permissions and trust:** worker Sessions run as your OS user with full tool access to their directory and the machine. The Policy rule, allowed lists, and prompt rules are guardrails, not an OS sandbox. Do not point it at credentials you would not let an agent read.
- **Model use:** the main Session evaluates/coordinates and each worker runs its own Session; both consume the DSH model configured for the profile (or the role model you choose in Execution/Eval). Watch usage on your provider plan.
- **Not migrated from the legacy DSH 0.2 deployment:** the old dedicated WSL profile and its SQLite data are separate. Do not point the native plugin at an old state directory whose account CLI paths belong to WSL; configure the native plugin with paths on the DSH host instead.

For the concepts behind admission, Tickets, reports and the panel, read [docs/000-philosophy.md](docs/000-philosophy.md) through [docs/005-panel.md](docs/005-panel.md); [docs/007-architecture.md](docs/007-architecture.md) describes the implementation. [docs/006-deployment.md](docs/006-deployment.md) is retained for the earlier dedicated-profile deployment and for its detailed account/troubleshooting notes.
