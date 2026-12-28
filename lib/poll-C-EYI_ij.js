import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { basename, delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dshPath } from "@deepseek-ai/dsh-home-paths";
import s from "@deepseek-ai/schemastery";
//#region src/core/model.ts
/** Stable key of a thread across the whole domain. */
const threadKey = (ref) => `${ref.source}:${ref.id}`;
/**
* Normalizes valid timestamps to `Date#toISOString` form so stored timestamps compare lexicographically in memory and SQL;
* values that do not parse as a timestamp are returned unchanged.
*/
function isoTime(value) {
	const time = Date.parse(value);
	return Number.isFinite(time) ? new Date(time).toISOString() : value;
}
/**
* The tickets whose worker decides a person's follow-up: those it reached on their own Threads that can still decide it
* and did not hand it back. A ticket can while it is live, also once a person dropped its Subscription to the Thread, and
* while it is ended, not by a person, with the Trigger waiting to resume it. None once a person sent it to Eval, or while
* an Eval holds it, which an earlier version may have queued. While a ticket owns it, the message goes to no Eval, and the
* main Session may only stop the work on it.
*/
function followupOwners(trigger, records) {
	if (!trigger.human) return [];
	const disposition = records.triggers.disposition(trigger.id);
	if (!disposition || disposition.requeued) return [];
	const returned = new Set(disposition.handbacks?.map((item) => item.ticketId));
	const reached = disposition.fanout.filter((id) => !returned.has(id) && !disposition.context?.includes(id));
	if (!reached.length || records.threads.get(threadKey(trigger.threads[0]))?.evaluating?.triggerIds.includes(trigger.id)) return [];
	return reached.filter((id) => {
		const ticket = records.tickets.get(id);
		return !!ticket && (liveTicket(ticket) || ticket.ended?.by !== "human" && ticket.inputs.some((input) => input.kind === "trigger" && input.triggerId === trigger.id && ticket.undelivered.includes(input.id)));
	});
}
/**
* Whether a Decision settled what a person's message asks for: a stop on it, taken or refused, decides only that ticket's
* work, routing it to a ticket leaves it to that ticket's worker, and an unavailable one decided nothing.
*/
const settled = (decision) => !["stop", "unavailable"].includes(decision.kind) && !decision.reason.some((reason) => [
	"stopNotExplicit",
	"stopUnknown",
	"routed"
].includes(reason.code));
/** Whether a ticket is open: it has not ended. */
const liveTicket = (ticket) => !ticket.ended;
/** How a ticket ended. */
const ticketOutcome = (ticket) => ticket.ended?.outcome;
const runningAssignment = (ticket) => ticket.assignments.find((assignment) => assignment.state === "running");
/**
* Whether a Trigger reached a ticket: it started the ticket, came to it as an Input, or is on a Thread the ticket subscribes
* to; with `context` false, not a Thread the ticket follows only for context, where its worker may read but not write.
*/
function reached(ticket, trigger, thread, context = true) {
	if (ticket.origin.triggerId === trigger.id) return true;
	const input = ticket.inputs.some((item) => item.kind === "trigger" && item.triggerId === trigger.id);
	return trigger.threads.some((ref) => {
		const current = thread(threadKey(ref));
		return current?.subscriptions.includes(ticket.id) === true && (context || !current.context?.includes(ticket.id));
	}) || input && (context || !trigger.threads.every((ref) => thread(threadKey(ref))?.context?.includes(ticket.id)));
}
const latestAssignment = (ticket) => ticket.assignments.at(-1);
/** The latest report any of a ticket's Assignments made, which is what the ticket last said. */
const latestReport = (ticket) => ticket.assignments.findLast((assignment) => assignment.report)?.report;
/**
* Until when a ticket's worker had a turn to read what reached it: its latest report, but a progress report when `progress`
* is false, or the end of its latest turn, whichever is later.
*/
function readUntil(ticket, progress = true) {
	return [(ticket.assignments.findLast((assignment) => assignment.report && (progress || assignment.report.state !== "progress"))?.report)?.at ?? "", ...ticket.assignments.map((assignment) => assignment.idleAt ?? "")].reduce((a, b) => a > b ? a : b);
}
/**
* Whether a ticket waits for a person: its latest Assignment reported blocked or failed, and no person's message reached it
* since. A later report that is neither, a person's message, or a retry, which starts a new Assignment, lifts it.
*/
function waitsForPerson(ticket) {
	const report = latestAssignment(ticket)?.report;
	if (report?.state !== "blocked" && report?.state !== "failed") return false;
	return !ticket.inputs.some((input) => input.kind === "trigger" && input.human && !input.context && input.at > report.at);
}
//#endregion
//#region src/core/ids.ts
/** Stable content-derived identifiers; equal inputs always produce the same id. */
function key(...values) {
	return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}
//#endregion
//#region src/limits.ts
/** Validation bounds shared between host schemas and management panel forms. */
const LIMITS = {
	ruleName: 100,
	ruleInstruction: 2e3,
	evalTimeoutSeconds: {
		min: 30,
		max: 600
	},
	maxWorkers: {
		min: 1,
		max: 16
	},
	prepareCommand: 4e3,
	promptMaxChars: {
		min: 1e3,
		max: 1e6
	},
	admissionContextMaxPages: {
		min: 1,
		max: 100
	},
	admissionContextTimeoutMs: {
		min: 1,
		max: 9e4
	}
};
//#endregion
//#region src/infra/text.ts
/** Word counting and string formatting utilities for IM message limits and templates. */
const words = new Intl.Segmenter("zh", { granularity: "word" });
/** Counts word-like segments across Chinese, English, and mixed text, ignoring punctuation. */
function wordCount(text) {
	let count = 0;
	for (const segment of words.segment(text)) if (segment.isWordLike) count++;
	return count;
}
/** Validates that an outgoing IM Markdown message does not exceed `IM_WORDS` (link labels and URLs both count toward the limit). */
function checkedImText(text) {
	const count = wordCount(text);
	if (count > 100) throw new Error(`IM message has ${count} words; maximum is 100. Rewrite as a short high-level update. Do not split it into multiple messages.`);
	return text;
}
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
/** Case-insensitive comparison for GitHub logins and repository names. */
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
//#endregion
//#region src/setup.ts
/** Structured startup and configuration errors with the settings location where the operator can fix them. */
const SETUP_PROBLEMS = {
	foreignFile: ["deployment", "{file} was not written by llf-superagent; move it, or choose another state directory."],
	gitTooOld: ["deployment", "git does not read the github.com credential configuration llf-superagent writes; llf-superagent needs git 2.32 or later."],
	environmentFailed: ["deployment", "Preparing the agent environment failed."],
	repositoryUnset: ["github", "The GitHub Source names no repository."],
	agentCliUnset: ["github", "The agent GitHub CLI is not set."],
	agentCliMissing: ["github", "The agent GitHub CLI was not found."],
	agentCliSignedOut: ["github", "The agent GitHub CLI cannot read its account."],
	agentCliNoAccount: ["github", "The agent GitHub CLI did not report a GitHub account."],
	repositoryUnreadable: ["github", "@{account} cannot read {repository}."],
	repositoryUnreported: ["github", "The agent GitHub CLI did not return {repository}."],
	repositoryReadOnly: ["github", "@{account} cannot push to {repository}."],
	gitlabHostUnset: ["gitlab", "The GitLab Source names no GitLab instance."],
	gitlabHostInvalid: ["gitlab", "The GitLab instance URL {host} is not a valid HTTP(S) URL."],
	gitlabProjectUnset: ["gitlab", "The GitLab Source names no project."],
	gitlabProjectInvalid: ["gitlab", "The GitLab project {project} is not a valid group/project path."],
	gitlabCliUnset: ["gitlab", "The agent GitLab CLI is not set."],
	gitlabCliMissing: ["gitlab", "The agent GitLab CLI was not found."],
	gitlabCliSignedOut: ["gitlab", "The agent GitLab CLI cannot read its account."],
	gitlabCliNoAccount: ["gitlab", "The agent GitLab CLI did not report a GitLab account."],
	gitlabProjectUnreadable: ["gitlab", "@{account} cannot read {project}."],
	gitlabProjectUnreported: ["gitlab", "The agent GitLab CLI did not return {project}."],
	gitlabProjectReadOnly: ["gitlab", "@{account} cannot push to {project}."],
	gitlabBranchMissing: ["gitlab", "The GitLab project has no default branch to work from."],
	gitlabBranchNotFound: ["gitlab", "The GitLab project {project} has no branch {branch}."],
	feishuCliFailed: ["feishu", "The bot lark-cli does not work."],
	feishuNoApp: ["feishu", "auth status of the bot lark-cli did not report the app."],
	feishuBotNotReady: ["feishu", "The bot identity of app {app} is {status}; configure the app secret with lark-cli."],
	feishuUserIdentity: ["feishu", "The bot lark-cli allows user identities (strict mode {mode}); give the bot its own lark-cli configuration in strict mode bot, as docs/006-deployment.md describes."],
	feishuNoBot: ["feishu", "The Feishu bot API did not return the bot's open_id."]
};
/**
* Thrown by deployment and account verification checks when a required CLI, account, or repository check fails.
* `Setup` records it for the management overview, and the HTTP layer returns `problem` so the panel can localize it.
*/
var SetupError = class extends Error {
	code;
	values;
	place;
	constructor(code, values = {}) {
		const [place, text] = SETUP_PROBLEMS[code];
		const sentence = fill(text, values);
		super(values.output ? `${sentence}\n${values.output}` : sentence);
		this.code = code;
		this.values = values;
		this.place = place;
	}
	get problem() {
		return {
			place: this.place,
			code: this.code,
			values: this.values,
			detail: this.message
		};
	}
};
//#endregion
//#region src/infra/commands.ts
/** Subprocess wrapper for running gh, lark-cli, and git commands under the deployment's configured accounts. */
const exec = promisify(execFile);
const TIMEOUT_MS = 9e4;
/**
* Error thrown by Commands when a CLI invocation fails, capturing stderr diagnostics, API error codes, and exit status without echoing command arguments.
* Source channels and pollers inspect its code to distinguish deleted conversations from retryable failures.
*/
var CliError = class extends Error {
	code;
	exitCode;
	constructor(message, code, exitCode) {
		super(message);
		this.code = code;
		this.exitCode = exitCode;
	}
};
/** Extracts a sanitized error from a failed subprocess without echoing argv, which may contain message text. */
function commandError(error, program = "command") {
	if (error instanceof Error && error.name === "AbortError") return error;
	const exitCode = error && typeof error === "object" && "code" in error && typeof error.code === "number" ? error.code : void 0;
	if (error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string") {
		const stderr = error.stderr.trim();
		let parsed;
		try {
			parsed = JSON.parse(stderr.slice(stderr.indexOf("{")));
		} catch {}
		const code = parsed?.error?.code;
		if (parsed?.error?.message) return new CliError(`${parsed.error.message}${code ? ` (${code})` : ""}`, code, exitCode);
		if (stderr) return new CliError(stderr.slice(0, 2e3), Number(/\bHTTP (\d{3})\b/.exec(stderr)?.[1]) || void 0, exitCode);
	}
	return new CliError(`${basename(program)} ${ended(error)}`, void 0, exitCode);
}
function ended(error) {
	const { killed, signal, code } = error ?? {};
	if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "printed more output than it may";
	if (killed && signal === "SIGTERM") return `timed out after ${TIMEOUT_MS / 1e3} s`;
	if (signal) return `was stopped by ${signal}`;
	if (typeof code === "number") return `exited with code ${code}`;
	return typeof code === "string" ? `could not run: ${code}` : "failed";
}
/** Parses array elements against a schema, skipping invalid items and incrementing `tally.skipped`. */
function validItems(item, list, tally) {
	const items = list.flatMap((value) => {
		const parsed = item.safeParse(value);
		return parsed.success ? [parsed.data] : [];
	});
	if (tally) tally.skipped += list.length - items.length;
	return items;
}
/** Rewrites Feishu error 232011 (bot not in chat) with remediation instructions. */
function membership(error) {
	if (!(error instanceof CliError) || error.code !== 232011) return error;
	return new CliError("The Feishu bot is not a member of the chat. Add the bot in the chat settings, then retry.", error.code, error.exitCode);
}
/**
* Executes gh, lark-cli, and git subprocesses with deployment account credentials, timeouts, and abort signals.
* Restricts GitHub API calls to the configured repository and translates CLI failures into CliError instances for Sources, MasterAssessor, Outbox, and Settings.
*/
var Commands = class Commands {
	resolved;
	environment;
	signal;
	/**
	* @param resolved - returns the resolved deployment setup, or throws while setup is still pending.
	* @param environment - variables overriding `process.env` for every command (such as isolated git settings).
	*/
	constructor(resolved, environment, signal) {
		this.resolved = resolved;
		this.environment = environment;
		this.signal = signal;
	}
	get deployment() {
		return this.resolved();
	}
	get repository() {
		return this.deployment.repository;
	}
	withSignal(signal) {
		return signal ? new Commands(this.resolved, this.environment, AbortSignal.any([this.signal, signal])) : this;
	}
	async run(program, args, cwd, extraEnv) {
		try {
			const { stdout } = await exec(program, args, {
				cwd,
				signal: this.signal,
				timeout: TIMEOUT_MS,
				maxBuffer: 16777216,
				env: {
					...process.env,
					...this.environment,
					...extraEnv,
					GH_PROMPT_DISABLED: "1",
					LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
					LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1"
				}
			});
			return stdout;
		} catch (error) {
			throw commandError(error, program);
		}
	}
	/** Runs the agent's GitHub CLI and parses its JSON output; callers should prefer `api`, which is restricted to the configured repository and validates output. */
	async gh(args) {
		return JSON.parse(await this.run(this.deployment.github.cli, args));
	}
	async api(schema, ...rest) {
		if (typeof schema === "string") return this.run(this.deployment.github.cli, [
			"api",
			this.path(schema),
			...rest
		]);
		const [path = "", ...flags] = rest;
		return schema.parse(await this.gh([
			"api",
			this.path(path),
			...flags
		]));
	}
	/** Fetches all pages of a GitHub API list within the configured repository, skipping items that fail schema validation. */
	async pages(item, path, tally) {
		return validItems(item, z.array(z.array(z.unknown())).parse(await this.gh([
			"api",
			this.path(path),
			"--paginate",
			"--slurp"
		])).flat(), tally);
	}
	path(path) {
		if (/^\/|^[a-z]+:|(^|\/)\.\.?(\/|\?|$)/i.test(path)) throw new Error("GitHub calls are restricted to the configured repository");
		return path ? `repos/${this.repository}/${path}` : `repos/${this.repository}`;
	}
	/**
	* Runs the Feishu bot's `lark-cli` and returns the JSON `data` payload.
	* @throws CliError with Feishu's error code on failure (rewriting 232011 when the bot is not in the chat).
	*/
	async lark(args, cwd) {
		const bot = this.deployment.feishu;
		if (!bot) throw new Error("The Feishu Source has no working bot CLI");
		const output = await this.run(bot.cli, [
			...args,
			"--as",
			"bot",
			"--format",
			"json"
		], cwd).catch((error) => {
			throw membership(error);
		});
		const result = JSON.parse(output);
		const code = result.error?.code;
		if (!result.ok) throw membership(new CliError(`${result.error?.message ?? "Feishu command failed"}${code ? ` (${code})` : ""}`, code));
		return result.data;
	}
	/** Runs `git` on PATH using the agent's isolated git environment and credential helper. */
	async git(args, cwd) {
		return this.run("git", args, cwd);
	}
};
//#endregion
//#region src/infra/environment.ts
/**
* Process environment and CLI shims that bind git, gh, glab and lark-cli to the deployment's accounts and block disallowed commands.
* Variables read by workers avoid `KEY|PASSWORD|SECRET|TOKEN` in their names because DSH strips credential-shaped variables from child environments.
* Provides default-path guardrails rather than an OS-level security boundary, as workers run under the operator's OS user.
*/
const MARKER = "# Written by llf-superagent on every start; edits are lost.";
const WINDOWS = process.platform === "win32";
/** Markers of files written under the project's earlier names (`dsh-tag`, `dsh-go`, `dsh-freelancer`), which `llf-superagent` owns and replaces too. */
const LEGACY_MARKERS = [
	"dsh-tag",
	"dsh-go",
	"dsh-freelancer"
].map((name) => `# Written by ${name} on every start; edits are lost.`);
/** Commands workers need, which `blockedCommands` cannot block: the shims and git. */
const WORKER_COMMANDS = [
	"gh",
	"glab",
	"git",
	"lark-cli"
];
const workerBin = (stateDir) => join(stateDir, "worker-bin");
const workerGitConfig = (stateDir) => join(stateDir, "worker-gitconfig");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const gitQuote = (value) => `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
const credentialHelper = (cli) => `!${shellQuote(WINDOWS ? cli.replaceAll("\\", "/") : cli)} auth git-credential`;
function sameDirectory(a, b) {
	const real = (path) => {
		try {
			return realpathSync(path);
		} catch {
			return resolve(path);
		}
	};
	return real(a) === real(b);
}
function withoutDirectory(path, dir) {
	return path.split(delimiter).filter((entry) => !sameDirectory(entry, dir)).join(delimiter);
}
/**
* The variables that tell git which repository, work tree and index to act on. A host started inside git, such as by
* `git rebase --exec`, passes them on, and a git started below it would act on that repository. GIT_CEILING_DIRECTORIES is
* kept: it names no repository, and it stops git's search for one where the operator chose.
*/
const GIT_LOCATION = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_PREFIX",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE"
];
/**
* Returns environment variable overrides that strip ambient GitHub tokens, interactive prompts, the repository the host's own
* environment may name, and operator git identity/config overrides.
*/
function agentVariables(stateDir) {
	return {
		GH_TOKEN: void 0,
		GITHUB_TOKEN: void 0,
		GITLAB_TOKEN: void 0,
		GL_TOKEN: void 0,
		...Object.fromEntries(GIT_LOCATION.map((name) => [name, void 0])),
		GIT_CONFIG_GLOBAL: workerGitConfig(stateDir),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_COUNT: void 0,
		GIT_CONFIG_PARAMETERS: void 0,
		GIT_ASKPASS: "",
		SSH_ASKPASS: void 0,
		GIT_TERMINAL_PROMPT: "0",
		GIT_AUTHOR_NAME: void 0,
		GIT_COMMITTER_NAME: void 0,
		GIT_AUTHOR_EMAIL: void 0,
		GIT_COMMITTER_EMAIL: void 0
	};
}
/** True when a regular file starts with the llf-superagent marker in its first two lines; a symbolic link, directory, or other non-regular file never counts as written by llf-superagent. */
async function written(file) {
	if (!(await lstat(file)).isFile()) return false;
	const head = (await readFile(file, "utf8")).replaceAll("\r\n", "\n").split("\n", 2).map((line) => line.trimEnd());
	return [
		MARKER,
		`rem ${MARKER}`,
		...LEGACY_MARKERS
	].some((marker) => head.includes(marker));
}
async function own(file, text, mode = 420) {
	let foreign = false;
	try {
		foreign = !await written(file);
	} catch {}
	if (foreign) throw new SetupError("foreignFile", { file });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, text, { mode });
	await rename(temporary, file);
}
/**
* Environment overrides for the worker's shell tools and subprocesses: the isolated git configuration and the worker's
* command shims prepended to the caller's PATH. Entries set to `undefined` remove ambient GitHub tokens, repository
* locations, and operator git identities; DSH's subprocess layer understands those tombstones.
*/
function workerEnvironment(stateDir, base = process.env) {
	const original = WINDOWS ? base.Path ?? base.PATH ?? "" : base.PATH ?? "";
	return {
		...agentVariables(stateDir),
		PATH: [workerBin(stateDir), withoutDirectory(original, workerBin(stateDir))].filter(Boolean).join(delimiter)
	};
}
/**
* Atomically writes worker CLI shims and the isolated git configuration file into the state directory, refusing to overwrite foreign files.
* Each shim strips the shim directory from PATH before exec so wrapper scripts resolving `gh` or `lark-cli` by name reach the real binary.
*/
async function writeEnvironment(deployment, blockedCommands) {
	const { stateDir, github, gitlabs = [], feishu } = deployment;
	const gitlabHosts = [...new Map(gitlabs.map((target) => [target.webUrl, target])).values()];
	const dir = workerBin(stateDir);
	await mkdir(dir, { recursive: true });
	const before = await readdir(dir);
	for (const name of before) {
		const file = join(dir, name);
		if (!await written(file)) throw new SetupError("foreignFile", { file });
	}
	const kept = /* @__PURE__ */ new Set();
	const shim = async (name, body) => {
		const filename = WINDOWS ? `${name}.cmd` : name;
		const temporary = join(dir, `.${filename}.${process.pid}.tmp`);
		const text = WINDOWS ? `@echo off\r\nrem ${MARKER}\r\n${body}\r\n` : `#!/bin/sh\n${MARKER}\n${body}\n`;
		await writeFile(temporary, text, { mode: 493 });
		await rename(temporary, join(dir, filename));
		kept.add(filename);
	};
	const withoutShims = [
		`self=${shellQuote(dir)}`,
		"rest=",
		"IFS=:",
		"set -f",
		"for entry in $PATH; do [ \"$entry\" = \"$self\" ] || rest=\"${rest:+$rest:}$entry\"; done",
		"set +f",
		"unset IFS",
		"PATH=$rest",
		"export PATH"
	].join("\n");
	const run = (program) => WINDOWS ? `call "${program}" %*` : `${withoutShims}\nexec ${shellQuote(program)} "$@"`;
	const fail = (message) => WINDOWS ? `@echo ${message} 1>&2\r\n@exit /b 1` : `echo ${shellQuote(message)} >&2\nexit 1`;
	await shim("gh", github.cli ? run(github.cli) : fail("gh is unavailable: this installation has no GitHub account."));
	if (gitlabs.length) await shim("glab", run(gitlabs[0].cli));
	await shim("lark-cli", feishu ? run(feishu.cli) : fail("lark-cli is unavailable: this installation has no Feishu bot."));
	const acting = [github.cli ? `gh, which acts as ${github.login}` : "", gitlabs.length ? `glab, which acts as ${[...new Set(gitlabs.map((target) => target.login))].join(", ")}` : ""].filter(Boolean).join(" or ");
	for (const name of new Set(blockedCommands.filter((name) => !WORKER_COMMANDS.includes(name)))) await shim(WINDOWS ? name.replace(/\.(?:cmd|bat|exe)$/i, "") : name, fail(`${name} is blocked in this installation; use ${acting || "an allowed CLI"}.`));
	for (const name of before) if (!kept.has(name)) await unlink(join(dir, name));
	const config = [
		MARKER,
		"[user]",
		"	useConfigOnly = true",
		"[credential]",
		"	helper =",
		...WINDOWS ? ["[http]", "	sslBackend = schannel"] : [],
		...github.cli ? [
			"[credential \"https://github.com\"]",
			`\thelper = ${gitQuote(credentialHelper(github.cli))}`,
			"[url \"https://github.com/\"]",
			"	insteadOf = git@github.com:",
			"	insteadOf = ssh://git@github.com/"
		] : [],
		...gitlabHosts.flatMap((target) => [`[credential "${target.webUrl}"]`, `\thelper = ${gitQuote(credentialHelper(target.cli))}`]),
		"[filter \"lfs\"]",
		"	clean = git-lfs clean -- %f",
		"	smudge = git-lfs smudge -- %f",
		"	process = git-lfs filter-process",
		"	required = true"
	];
	await own(workerGitConfig(stateDir), config.join("\n") + "\n");
}
/** Spawns a command through the DSH subprocess runtime, which strips credential-shaped environment variables. */
async function runAsWorker(subprocess, argv, cwd, signal, env) {
	const handle = subprocess.spawn({
		argv,
		cwd,
		graceMs: 2e3,
		signal,
		...env ? { env } : {},
		stdio: {
			stdin: "ignore",
			stdout: { maxBytes: 1 << 20 },
			stderr: { maxBytes: 65536 }
		}
	});
	const { exitCode } = await handle.done;
	const read = (reader) => reader?.readFrom(0).text ?? "";
	if (exitCode === 0) return read(handle.collected.stdout);
	const ended = exitCode === null ? "was stopped before it finished" : `exited with ${exitCode}`;
	throw new CliError(read(handle.collected.stderr).trim() || `${argv.join(" ")} ${ended}`, void 0, exitCode ?? void 0);
}
/** Verifies that worker git invocations resolve each configured code host's credential helper. */
async function verifyEnvironment(deployment, subprocess, signal, env) {
	const { github, gitlabs = [], stateDir } = deployment;
	const normalize = (value) => {
		if (!WINDOWS) return value;
		return value.startsWith("file:") ? `file:${value.slice(5).replaceAll("\\", "/").toLowerCase()}` : value;
	};
	const checks = [...github.cli ? [{
		url: "https://github.com",
		cli: github.cli
	}] : [], ...[...new Map(gitlabs.map((target) => [target.webUrl, target])).values()].map((target) => ({
		url: target.webUrl,
		cli: target.cli
	}))];
	for (const check of checks) {
		const helpers = (await runAsWorker(subprocess, [
			"git",
			"config",
			"-z",
			"--show-origin",
			"--get-all",
			`credential.${check.url}.helper`
		], stateDir, AbortSignal.any([signal, AbortSignal.timeout(6e4)]), env).catch(() => "")).split("\0");
		const expected = [
			`file:${workerGitConfig(stateDir)}`,
			credentialHelper(check.cli),
			""
		];
		if (helpers.map(normalize).join("\0") !== expected.map(normalize).join("\0")) throw new SetupError("gitTooOld");
	}
}
/**
* Verifies that a ticket directory's local or worktree git config defines no custom `credential.*` or `http.*extraheader`
* keys, which the agent's git would read from the repository's own config and act on.
*/
async function verifyDirectory(directory, subprocess, signal, env) {
	const scoped = (await runAsWorker(subprocess, [
		"git",
		"config",
		"-z",
		"--show-scope",
		"--get-regexp",
		"^(credential\\..*|http\\..*extraheader)$"
	], directory, AbortSignal.any([signal, AbortSignal.timeout(6e4)]), env).catch((error) => {
		if (error instanceof CliError && error.exitCode === 1) return "";
		throw error;
	})).split("\0");
	const local = scoped.flatMap((scope, index) => index % 2 === 0 && (scope === "local" || scope === "worktree") ? [scoped[index + 1].split("\n")[0]] : []);
	if (local.length) throw new Error(`The git configuration of the repository in ${directory} sets ${local.join(", ")}, which the agent's git would also read; remove them.`);
}
//#endregion
//#region src/deployment.ts
/** Plugin configuration and startup verification for repository access and agent CLI identities. */
const reason = (error) => error instanceof Error ? error.message : String(error);
/** Default location of the plugin's state, inside the DSH home's state category. */
const defaultStateDir = () => dshPath("state", "llf-superagent");
/** Plugin configuration of the llf-superagent entry. Volatile fields apply without a restart because llf-superagent reads them on each use; changing `stateDir` remounts the plugin. */
const Config = s.object({
	stateDir: s.string().default(defaultStateDir()).description("Directory for the database, locks, worker shims, the agent's git configuration and, by default, the ticket directories. Absolute path; defaults to the DSH home's state/llf-superagent directory."),
	promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(1e5).description("Largest saved prompt configuration, in characters.").volatile(),
	admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10).description("Pages of thread context one assessment may read.").volatile(),
	admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1).default(15e3).description("Time limit of one context read during an assessment, in milliseconds.").volatile()
});
const MOVED = {
	repository: "on the GitHub Source",
	branchPrefix: "in the prepare command of the Execution settings",
	github: "on the GitHub Source",
	feishu: "on the Feishu Source",
	author: "prompt text",
	repositoryPath: "in the prepare command of the Execution settings",
	worktreeRoot: "the ticket directory of the Execution settings",
	blockedCommands: "in the Execution settings"
};
/** Read machine settings and reject unknown configuration keys (naming where deprecated keys moved). */
function machineOf(config) {
	const unknown = Object.keys(config).filter((key) => !(key in (Config.dict ?? {})));
	if (unknown.length) throw new Error(`llf-superagent configuration has keys it does not use: ${unknown.map((key) => MOVED[key] ? `${key} (now ${MOVED[key]})` : key).join(", ")}; docs/006-deployment.md lists the keys`);
	const { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config;
	if (!stateDir || !isAbsolute(stateDir)) throw new Error("llf-superagent stateDir must be an absolute path");
	return {
		stateDir,
		promptMaxChars,
		admissionContextMaxPages,
		admissionContextTimeoutMs
	};
}
const GithubAccountsSchema = z.object({
	repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, "owner/name").default(""),
	cli: z.string().trim().default("")
});
/** One more GitLab project on the same glab CLI; `id` is the row key the settings form uses. */
const GitLabProjectEntrySchema = z.object({
	id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes").default(""),
	host: z.string().trim().default(""),
	project: z.string().trim().default(""),
	branch: z.string().trim().default("")
}).strict();
/** Self-hosted GitLab settings; the first project uses host/project/branch, extra projects use `projects`. An empty branch follows the project's default branch. */
const GitLabAccountsSchema = z.object({
	host: z.string().trim().default(""),
	project: z.string().trim().default(""),
	cli: z.string().trim().default(""),
	branch: z.string().trim().default(""),
	projects: z.array(GitLabProjectEntrySchema).default([])
});
const FeishuBotSchema = z.object({ cli: z.string().trim().default("") });
/** Source configuration keys that affect deployment setup and trigger a restart when changed. */
const SETUP_FIELDS = {
	github: Object.keys(GithubAccountsSchema.shape),
	gitlab: Object.keys(GitLabAccountsSchema.shape),
	feishu: Object.keys(FeishuBotSchema.shape)
};
/** Stable identity of a GitLab project across one host; URL and Thread prefixes carry it so equal IIDs in two projects never collide. */
const gitlabTargetId = (host, project) => createHash("sha1").update(`${host.toLowerCase()}/${project}`).digest("hex").slice(0, 12);
/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
function executable(name, path, exclude) {
	if ((name.includes("/") || name.includes("\\")) && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`);
	const windows = process.platform === "win32";
	const extensions = windows && !extname(name) ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
	const names = windows ? [name, ...extensions.map((extension) => `${name}${extension}`)] : [name];
	const candidates = isAbsolute(name) ? [name] : path.split(delimiter).filter((dir) => isAbsolute(dir) && !(exclude && sameDirectory(dir, exclude))).flatMap((dir) => names.map((candidate) => join(dir, candidate)));
	for (const candidate of candidates) try {
		if (statSync(candidate).isFile()) {
			if (windows || (accessSync(candidate, constants.X_OK), true)) return candidate;
		}
	} catch {}
	throw new Error(`${name} is not an executable file${isAbsolute(name) ? "" : " on PATH"}`);
}
/** Run startup checks through DSH's subprocess service with the worker's isolated environment. */
function workerProbe(subprocess, stateDir, cwd, signal) {
	const env = workerEnvironment(stateDir);
	return (argv, extra) => runAsWorker(subprocess, argv, cwd, AbortSignal.any([signal, AbortSignal.timeout(6e4)]), {
		...env,
		...extra
	});
}
const GithubUser = z.object({
	login: z.string().regex(/^[A-Za-z0-9-]+$/),
	id: z.number().int().positive()
});
const RepositoryAccess = z.object({
	name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
	push: z.boolean().nullable()
});
function parsed(schema, text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return;
	}
	const result = schema.safeParse(value);
	return result.success ? result.data : void 0;
}
/** Verify the agent's GitHub CLI identity and push access to the configured repository. */
async function resolveDeployment(machine, github, probe, path = process.env.PATH ?? "") {
	const { stateDir } = machine;
	const accounts = GithubAccountsSchema.parse(github ?? {});
	const remote = accounts.repository;
	if (!remote) throw new SetupError("repositoryUnset");
	if (!accounts.cli) throw new SetupError("agentCliUnset");
	let cli;
	try {
		cli = executable(accounts.cli, path, workerBin(stateDir));
	} catch (error) {
		throw new SetupError("agentCliMissing", { output: reason(error) });
	}
	const text = await probe([
		cli,
		"api",
		"user"
	]).catch((error) => {
		throw new SetupError("agentCliSignedOut", { output: reason(error) });
	});
	const agent = parsed(GithubUser, text);
	if (!agent) throw new SetupError("agentCliNoAccount");
	const access = parsed(RepositoryAccess, await probe([
		cli,
		"api",
		`repos/${remote}`,
		"--jq",
		"{name: .full_name, push: .permissions.push}"
	]).catch((error) => {
		throw new SetupError("repositoryUnreadable", {
			account: agent.login,
			repository: remote,
			output: reason(error)
		});
	}));
	if (!access) throw new SetupError("repositoryUnreported", { repository: remote });
	const repository = access.name;
	if (access.push !== true) throw new SetupError("repositoryReadOnly", {
		account: agent.login,
		repository
	});
	return {
		...machine,
		repository,
		github: {
			cli,
			login: agent.login,
			noreply: `${agent.id}+${agent.login}@users.noreply.github.com`
		}
	};
}
/** Normalize a configured GitLab instance URL to the browser origin and the hostname `glab` expects. */
function gitlabHostOf(raw) {
	const text = raw.trim();
	if (!text) return void 0;
	let url;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		return;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:" || url.username || url.password || url.search || url.hash) return void 0;
	if (url.pathname !== "/" && url.pathname !== "") return void 0;
	return {
		host: url.host,
		webUrl: `${url.protocol}//${url.host}`
	};
}
/** Normalize a GitLab project path, which may contain subgroups such as `group/sub/project`. */
function gitlabProjectPath(raw) {
	const path = raw.trim().replace(/^\/+|\/+$/g, "");
	return /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(path) ? path : void 0;
}
const GitLabUser = z.looseObject({
	id: z.number().int().positive(),
	username: z.string().regex(/^[A-Za-z0-9_.-]+$/),
	name: z.string().optional(),
	email: z.string().nullish(),
	bot: z.boolean().optional(),
	user_type: z.string().optional()
});
const GitLabProject = z.looseObject({
	id: z.number().int().positive(),
	path_with_namespace: z.string(),
	default_branch: z.string().nullish(),
	web_url: z.string().nullish(),
	jobs_enabled: z.boolean().optional(),
	permissions: z.looseObject({
		project_access: z.looseObject({ access_level: z.number() }).nullish(),
		group_access: z.looseObject({ access_level: z.number() }).nullish()
	}).nullish()
});
const GitLabAccess = 30;
/**
* Verify the agent's GitLab CLI identity, push access to the configured self-hosted project, and that its working branch exists.
* `glab` must be logged in to this host; the check never reads a token from plugin settings.
*/
async function resolveGitLab(machine, gitlab, probe, path = process.env.PATH ?? "") {
	const { stateDir } = machine;
	const accounts = GitLabAccountsSchema.parse(gitlab ?? {});
	if (!accounts.host) throw new SetupError("gitlabHostUnset");
	const host = gitlabHostOf(accounts.host);
	if (!host) throw new SetupError("gitlabHostInvalid", { host: accounts.host });
	if (!accounts.project) throw new SetupError("gitlabProjectUnset");
	const projectPath = gitlabProjectPath(accounts.project);
	if (!projectPath) throw new SetupError("gitlabProjectInvalid", { project: accounts.project });
	if (!accounts.cli) throw new SetupError("gitlabCliUnset");
	let cli;
	try {
		cli = executable(accounts.cli, path, workerBin(stateDir));
	} catch (error) {
		throw new SetupError("gitlabCliMissing", { output: reason(error) });
	}
	const api = (path) => probe([
		cli,
		"api",
		path
	], { GITLAB_HOST: host.host });
	const userText = await api("user").catch((error) => {
		throw new SetupError("gitlabCliSignedOut", { output: reason(error) });
	});
	const user = parsed(GitLabUser, userText);
	if (!user) throw new SetupError("gitlabCliNoAccount");
	const projectText = await api(`projects/${encodeURIComponent(projectPath)}`).catch((error) => {
		throw new SetupError("gitlabProjectUnreadable", {
			account: user.username,
			project: projectPath,
			output: reason(error)
		});
	});
	const project = parsed(GitLabProject, projectText);
	if (!project) throw new SetupError("gitlabProjectUnreported", { project: projectPath });
	const canonical = project.path_with_namespace;
	if (Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0) < GitLabAccess) throw new SetupError("gitlabProjectReadOnly", {
		account: user.username,
		project: canonical
	});
	const defaultBranch = project.default_branch?.trim() ?? "";
	const requested = accounts.branch || defaultBranch;
	if (!requested) throw new SetupError("gitlabBranchMissing", { project: canonical });
	const branchText = await api(`projects/${project.id}/repository/branches/${encodeURIComponent(requested)}`).catch((error) => {
		throw new SetupError("gitlabBranchNotFound", {
			project: canonical,
			branch: requested,
			output: reason(error)
		});
	});
	const branch = parsed(z.looseObject({ name: z.string() }), branchText);
	if (!branch?.name) throw new SetupError("gitlabBranchNotFound", {
		project: canonical,
		branch: requested
	});
	return {
		id: gitlabTargetId(host.host, canonical),
		cli,
		host: host.host,
		webUrl: host.webUrl,
		login: user.username,
		userId: user.id,
		project: canonical,
		projectId: project.id,
		branch: branch.name,
		defaultBranch,
		jobsEnabled: project.jobs_enabled === true,
		email: user.email?.trim() || `${user.username}@noreply.${host.host.split(":")[0]}`
	};
}
/** Resolve the primary GitLab project and every extra project, sharing one glab CLI; duplicate instance+project pairs are kept once. */
async function resolveGitLabs(machine, gitlab, probe, path = process.env.PATH ?? "") {
	const accounts = GitLabAccountsSchema.parse(gitlab ?? {});
	const targets = /* @__PURE__ */ new Map();
	const primary = await resolveGitLab(machine, {
		host: accounts.host,
		project: accounts.project,
		cli: accounts.cli,
		branch: accounts.branch
	}, probe, path);
	targets.set(primary.id, primary);
	for (const extra of accounts.projects) {
		const dep = await resolveGitLab(machine, {
			host: extra.host,
			project: extra.project,
			cli: accounts.cli,
			branch: extra.branch
		}, probe, path);
		if (!targets.has(dep.id)) targets.set(dep.id, dep);
	}
	return [...targets.values()];
}
const AuthStatus = z.object({
	appId: z.string().regex(/^cli_[A-Za-z0-9]+$/),
	brand: z.enum(["feishu", "lark"]).default("feishu"),
	identities: z.object({ bot: z.object({ status: z.string() }) })
});
const BotInfo = z.object({ bot: z.object({
	open_id: z.string().regex(/^ou_[A-Za-z0-9]+$/),
	app_name: z.string().default("")
}) });
/**
* Verify that the configured Feishu CLI is authenticated as a bot and restricted to strict mode `bot`.
* Workers invoke this CLI as `lark-cli`, so a CLI that also permits a user identity would let workers act as that user.
*/
async function resolveFeishuBot(machine, feishu, probe, path = process.env.PATH ?? "") {
	const { cli: name } = FeishuBotSchema.parse(feishu ?? {});
	if (!name) return void 0;
	const fail = (error) => {
		throw error instanceof SetupError ? error : new SetupError("feishuCliFailed", { output: reason(error) });
	};
	let cli = "";
	try {
		cli = executable(name, path, workerBin(machine.stateDir));
	} catch (error) {
		fail(error);
	}
	const run = (...args) => probe([cli, ...args], {
		LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
		LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1"
	}).catch(fail);
	const text = await run("auth", "status");
	const status = parsed(AuthStatus, text.slice(text.indexOf("{")));
	if (!status) return fail(new SetupError("feishuNoApp"));
	if (status.identities.bot.status !== "ready") fail(new SetupError("feishuBotNotReady", {
		app: status.appId,
		status: status.identities.bot.status
	}));
	const mode = /strict-mode:\s*(\w+)/.exec(await run("config", "strict-mode"))?.[1];
	if (mode !== "bot") fail(new SetupError("feishuUserIdentity", { mode: mode ?? "unknown" }));
	const info = parsed(BotInfo, (await run("api", "GET", "/open-apis/bot/v3/info", "--as", "bot", "--format", "ndjson")).split("\n")[0] ?? "");
	if (!info) return fail(new SetupError("feishuNoBot"));
	return {
		cli,
		appId: status.appId,
		brand: status.brand,
		botId: info.bot.open_id,
		name: info.bot.app_name
	};
}
//#endregion
//#region src/sources/host.ts
/** Fixed English health templates (`{name}` placeholders); the panel localizes each `code` in the interface language. */
const HEALTH_TEXT = {
	setupPending: "Waiting for the deployment check",
	sourceOff: "Off",
	githubUnset: "The Source is on, and no GitHub account is configured",
	gitlabUnset: "The Source is on, and no GitLab account is configured",
	feishuCliUnset: "The Source is on, and its bot lark-cli is not set",
	feishuBotMissing: "Waiting for the Feishu bot",
	pollFailures: "{count} consecutive failed polls; last: {error}"
};
function health(state, code, values = {}) {
	return {
		state,
		detail: fill(HEALTH_TEXT[code], values),
		code,
		...Object.keys(values).length ? { values } : {}
	};
}
const sourceContext = (host, kind) => host.context(kind);
//#endregion
//#region src/kv.ts
/** Define a single typed KV key; external Source plugins use `record` and `family` to type their own keys. */
const record = (key) => key;
/** Define a KV key family whose keys join `prefix` and name parts with `:` (or a custom `format`). */
function family(prefix, format = (...name) => name.join(":")) {
	return Object.assign((...name) => `${prefix}${format(...name)}`, { prefix });
}
const KV = {
	/** Store: current database schema version. */
	store: { schema: record("schema") },
	/** Settings: current revision, per-block revision, and saved settings snapshots (including the current one). */
	settings: {
		revision: record("settings-revision"),
		block: family("settings-block-revision:"),
		version: family("settings-version:")
	},
	/** Prompts: current revision and saved prompt versions. */
	prompts: {
		revision: record("prompt-revision"),
		version: family("prompt-version:"),
		/** The built-in text of a prompt part an override was edited from, by its `base`, which shows what an upgrade changed. */
		builtIn: family("prompt-built-in:")
	},
	/** Runtime: the main Session's ID. */
	runtime: { masterId: record("master-id") },
	/** Sessions: prompt revisions each Session has worked under, ordered oldest first; the last entry (`.at(-1)`) is its active revision. */
	sessions: { prompts: family("session-prompts:") },
	/** Schema 11 migration: legacy main-Session queues imported into the effect table. */
	queues: {
		relays: record("relay-queue"),
		unsubscribed: record("subscription-results"),
		prompts: record("prompt-notification"),
		settings: record("settings-notification")
	},
	/** Per-Source resolved display names mapping a named ID (such as a Feishu chat ID) to its display name. */
	sources: { labels: family("source-labels:") },
	/**
	* GitHub Source: notification cursor and pending retries; per-Issue/PR read cursor shared by notification and polled reads;
	* per-stream cursor, start times by kind, and ETag; default-branch CI state; and per-PR CI fingerprint and revision (`revision`
	* counts reported CI changes so each produces a distinct Trigger ID).
	*/
	github: {
		since: record("github-since"),
		retries: record("github-retry"),
		cursor: family("github-cursor:"),
		stream: family("github-stream:"),
		branchCi: record("github-branch-ci"),
		ci: family("github-ci:")
	},
	/**
	* GitLab Source: per-list repository read cursor, per-Issue/MR subscribed-thread cursor, and the working branch's
	* pipeline failure state with the revision counter that keeps each CI Trigger ID distinct.
	*/
	gitlab: {
		issues: family("gitlab-issues:"),
		mergeRequests: family("gitlab-merge-requests:"),
		threadCursor: family("gitlab-thread:"),
		branchCi: family("gitlab-branch-ci:")
	},
	/**
	* Feishu Source: known chats (`true` for direct messages); per-chat history cursor and active topics mapped from topic ID
	* to last-seen timestamp; and per-polled-thread seen message IDs and initialization flag.
	*/
	feishu: {
		chats: record("feishu-chats"),
		history: family("feishu-history:"),
		topics: family("feishu-history-threads:"),
		seen: family("thread-seen:"),
		initialized: family("thread-initialized:")
	}
};
//#endregion
//#region src/sources/poll.ts
/** Shared polling helpers for subscribed threads, overlap-safe cursors, and timer-friendly delays. */
/** How long a subscribed Thread with no live Ticket continues to be polled after its last Trigger or Ticket end. */
const POLL_HORIZON_MS = 12096e5;
/** True when a subscribed thread has a live ticket or recent activity/completion within `POLL_HORIZON_MS`. */
function polled(ctx, thread, now = Date.now()) {
	const tickets = thread.subscriptions.map((id) => ctx.tickets.get(id));
	if (tickets.some((ticket) => !!ticket && liveTicket(ticket))) return true;
	const times = [thread.lastAt ?? thread.createdAt, ...tickets.map((ticket) => ticket?.ended?.at ?? "")].map(Date.parse).filter(Number.isFinite);
	return now - Math.max(...times) < POLL_HORIZON_MS;
}
/** Steps a poll start timestamp back by 5 seconds so late-arriving remote events are not missed; deterministic trigger IDs deduplicate overlaps. */
const cursorAt = (started) => (/* @__PURE__ */ new Date(Date.parse(started) - 5e3)).toISOString();
/** Polls each subscribed Thread of `source` within the horizon independently; records failures on the Thread as `pollError` (unless `stopped()`) and clears `pollError` on success. */
async function pollThreads(ctx, source, stopped, poll, skip = () => false) {
	for (const thread of ctx.threads.subscribed(source)) {
		if (stopped()) return;
		if (skip(thread) || !polled(ctx, thread)) continue;
		try {
			await poll(thread);
			ctx.threads.patch(thread.key, { pollError: void 0 });
		} catch (error) {
			if (stopped()) return;
			ctx.threads.patch(thread.key, { pollError: String(error) });
		}
	}
}
/** Waits `ms` or until `signal` aborts using global `setTimeout` so test fake timers can drive polling loops. */
function pause(ms, signal) {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const stop = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal.addEventListener("abort", stop, { once: true });
	});
}
//#endregion
export { Commands as A, isoTime as B, verifyDirectory as C, workerEnvironment as D, workerBin as E, sameName as F, readUntil as G, latestReport as H, wordCount as I, threadKey as J, runningAssignment as K, LIMITS as L, SetupError as M, checkedImText as N, writeEnvironment as O, escapeRegExp as P, key as R, runAsWorker as S, withoutDirectory as T, liveTicket as U, latestAssignment as V, reached as W, waitsForPerson as X, ticketOutcome as Y, resolveFeishuBot as _, polled as a, WORKER_COMMANDS as b, sourceContext as c, GitLabAccountsSchema as d, GithubAccountsSchema as f, resolveDeployment as g, machineOf as h, pollThreads as i, validItems as j, CliError as k, Config as l, gitlabTargetId as m, cursorAt as n, KV as o, SETUP_FIELDS as p, settled as q, pause as r, health as s, POLL_HORIZON_MS as t, FeishuBotSchema as u, resolveGitLabs as v, verifyEnvironment as w, agentVariables as x, workerProbe as y, followupOwners as z };
