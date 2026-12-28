import { F as sameName, c as sourceContext, d as GitLabAccountsSchema, i as pollThreads$1, j as validItems, k as CliError, n as cursorAt, o as KV, r as pause, s as health } from "./poll-C-EYI_ij.js";
import { C as issueTrigger, D as pipelineTrigger, E as noteTrigger, O as targetThreadKey, S as gitlabPage, T as mergeRequestTrigger, _ as MergeRequestSchema, a as observeMergeRequest, b as ciThreadKey, c as latestBranchPipeline, f as gitlabDiscussions, g as IssueSchema, h as projectPath, l as pipelineFact, m as gitlabPost, o as readMergeRequest, p as gitlabPages, r as mergeRequestsOf, s as gitlabThreadContext, u as pipelineSummary, v as NoteSchema, w as mentions, x as gitlabLinks, y as SOURCE } from "./gitlab-mr-xppr8JFw.js";
import { z } from "zod";
//#region src/sources/gitlab-channel.ts
/** GitLab outbound channel: posts issue and merge request notes, including replies to inline diff discussions. */
const ReplySchema = NoteSchema;
const statusOf = (error) => error instanceof CliError ? error.code ?? (Number(/\b(404|410)\b/.exec(error.message)?.[1]) || void 0) : void 0;
const missing = (error) => {
	const code = statusOf(error);
	return code === 404 || code === 410;
};
/**
* Posts a note with an embedded HTML marker so retries do not duplicate it. An inline note replies in its discussion;
* if that discussion is gone the reply falls back to a top-level note on the merge request.
*/
async function sendGitLab(host, message) {
	const { commands } = host;
	const address = message.channel.address;
	const targets = commands.deployment.gitlabs ?? [];
	const gitlab = targets.find((target) => target.id === address.targetId) ?? (targets.length === 1 ? targets[0] : void 0);
	if (!gitlab) throw new Error("The GitLab Source has no configured account for this reply target");
	const target = address.target;
	const iid = Number(address.iid);
	if (target !== "issue" && target !== "mr" || !Number.isInteger(iid) || iid <= 0) throw new Error("Missing GitLab reply target");
	const marker = `<!-- llf-superagent:${message.id} -->`;
	const body = `${message.text}\n\n${marker}`;
	const area = target === "mr" ? "merge_requests" : "issues";
	try {
		const discussions = await gitlabDiscussions(commands, gitlab, target, iid);
		const mine = (text, username) => sameName(username, gitlab.login) && (text ?? "").includes(marker);
		let discussionId = address.discussionId;
		if (discussionId) {
			const discussion = discussions.find((item) => item.id === discussionId);
			if (discussion) {
				if (discussion.notes.some((note) => {
					const parsed = NoteSchema.safeParse(note);
					return parsed.success && mine(parsed.data.body, parsed.data.author.username);
				})) return "sent";
				if (await gitlabPost(commands, gitlab, ReplySchema, projectPath(gitlab, `/${area}/${iid}/discussions/${encodeURIComponent(discussionId)}/notes`), { body }).catch((error) => {
					if (missing(error)) return void 0;
					throw error;
				})) return "sent";
			}
			discussionId = void 0;
		}
		if (discussions.flatMap((item) => item.notes).flatMap((note) => {
			const parsed = NoteSchema.safeParse(note);
			return parsed.success ? [parsed.data] : [];
		}).some((note) => mine(note.body, note.author.username))) return "sent";
		await gitlabPost(commands, gitlab, ReplySchema, projectPath(gitlab, `/${area}/${iid}/notes`), { body });
		return "sent";
	} catch (error) {
		if (missing(error)) return "gone";
		throw error;
	}
}
function gitlabLink(address, links) {
	const iid = address.iid ?? "";
	const target = address.target === "mr" ? "mr" : "issue";
	const project = links.gitlabs?.find((item) => item.id === address.targetId) ?? (links.gitlabs?.length === 1 ? links.gitlabs[0] : void 0);
	return {
		url: address.url ?? (project ? gitlabPage(project, target, Number(iid)) : ""),
		label: target === "mr" ? {
			zh: `GitLab 合并请求 !${iid}`,
			en: `GitLab merge request !${iid}`
		} : {
			zh: `GitLab Issue #${iid}`,
			en: `GitLab issue #${iid}`
		}
	};
}
//#endregion
//#region src/sources/gitlab.ts
const GitLabConfigSchema = GitLabAccountsSchema.extend({
	pollSeconds: z.number().int().min(60).max(3600).default(60),
	failuresBeforeError: z.number().int().min(1).max(20).default(3),
	observeIssues: z.boolean().default(false),
	observeMergeRequests: z.boolean().default(false),
	observeComments: z.boolean().default(false),
	observeCi: z.boolean().default(false)
}).strict();
const OBSERVED = {
	issues: "observeIssues",
	mergeRequests: "observeMergeRequests",
	comments: "observeComments",
	ci: "observeCi"
};
function scopeOf(meta) {
	if (meta.ci === true) return typeof meta.branch === "string" ? "ci" : void 0;
	if (meta.kind === "issue") return "issues";
	if (meta.kind === "mr") return "mergeRequests";
	return meta.kind === "conversation" || meta.kind === "inline" ? "comments" : void 0;
}
const observedNote = (observed) => observed ? {
	zh: "全部",
	en: "All"
} : {
	zh: "仅 @",
	en: "@ only"
};
const gitlabKind = {
	kind: SOURCE,
	title: {
		zh: "GitLab（自建）",
		en: "GitLab (self-hosted)"
	},
	description: {
		zh: "智能体的自建 GitLab 账号：接收配置的 GitLab 项目里 @ 它的 Issue、合并请求、讨论与工作分支的流水线状态变化。",
		en: "The agent's accounts on self-hosted GitLab instances: receives issues, merge requests and discussions that mention it in the configured projects, and pipeline changes on their working branches."
	},
	schema: GitLabConfigSchema,
	fields: [
		{
			key: "host",
			type: "text",
			label: {
				zh: "GitLab 实例地址",
				en: "GitLab instance URL"
			},
			hint: {
				zh: "自建 GitLab 的地址，例如 https://gitlab.example.com。保存时用这里的 glab 登录检查账号、项目和分支，然后重启 llf-superagent。",
				en: "The self-hosted GitLab instance, for example https://gitlab.example.com. Saving checks the account, project and branch through glab logged in to it, then restarts llf-superagent."
			}
		},
		{
			key: "project",
			type: "text",
			label: {
				zh: "监听的项目",
				en: "Project"
			},
			hint: {
				zh: "项目的完整路径，可包含子组，例如 group/subgroup/project。这个来源只读写这一个项目。",
				en: "The full project path, including subgroups, for example group/subgroup/project. This Source reads and writes only this project."
			}
		},
		{
			key: "cli",
			type: "text",
			label: {
				zh: "智能体的 GitLab CLI",
				en: "Agent GitLab CLI"
			},
			hint: {
				zh: "命令名或绝对路径，通常是已登录这个自建实例的 glab（glab auth login --hostname <主机>）。保存时检查它登录的账号能否推送，然后重启 llf-superagent。",
				en: "A command name or absolute path, usually glab signed in to this instance (glab auth login --hostname <host>). Saving checks that its account can push, then restarts llf-superagent."
			}
		},
		{
			key: "branch",
			type: "text",
			label: {
				zh: "工作分支",
				en: "Working branch"
			},
			hint: {
				zh: "新工单从这个分支开始，合并请求以它为基准，分支流水线也看它。留空使用项目默认分支。准备命令可用 DSH_LLF_SUPERAGENT_GITLAB_BRANCH 检出它。",
				en: "New work starts from this branch, merge requests target it, and branch pipelines are watched on it. Leave empty for the project default branch. Prepare commands can check it out with DSH_LLF_SUPERAGENT_GITLAB_BRANCH."
			}
		},
		{
			key: "projects",
			type: "rows",
			label: {
				zh: "更多 GitLab 项目",
				en: "More GitLab projects"
			},
			hint: {
				zh: "可选的更多项目，可与第一个项目在同一实例或不同实例；它们共用上面的 glab CLI，每个实例都要先用 glab auth login 登录。每个项目有自己的工作分支和轮询。",
				en: "Optional extra projects, on the same or another instance; they share the glab CLI above, which must be signed in to each instance. Every project has its own working branch and polling."
			},
			columns: [
				{
					key: "id",
					type: "text",
					label: {
						zh: "项目键",
						en: "Project key"
					},
					pattern: "[a-z0-9][a-z0-9-]*"
				},
				{
					key: "host",
					type: "text",
					label: {
						zh: "GitLab 实例地址",
						en: "GitLab instance URL"
					}
				},
				{
					key: "project",
					type: "text",
					label: {
						zh: "项目路径",
						en: "Project path"
					}
				},
				{
					key: "branch",
					type: "text",
					label: {
						zh: "工作分支（可空）",
						en: "Working branch (optional)"
					},
					optional: true
				}
			]
		},
		{
			key: "pollSeconds",
			type: "number",
			advanced: true,
			min: 60,
			max: 3600,
			label: {
				zh: "轮询间隔 / 秒",
				en: "Polling interval / seconds"
			}
		},
		{
			key: "failuresBeforeError",
			type: "number",
			advanced: true,
			min: 1,
			max: 20,
			label: {
				zh: "连续失败几次后报告异常",
				en: "Failed polls before reporting an error"
			}
		},
		{
			key: "observeIssues",
			type: "switch",
			label: {
				zh: "接收仓库里的新 Issue",
				en: "Receive new issues in the project"
			},
			hint: {
				zh: "打开后，没有 @ 智能体的新 Issue 也会收到，由策略的接收表决定是否成为候选。从打开来源的时候开始，不读以前的。",
				en: "New issues that do not mention the agent are received too, and the Policy's admission table decides whether they become candidates. Starts when the Source starts; earlier ones are not read."
			}
		},
		{
			key: "observeMergeRequests",
			type: "switch",
			label: {
				zh: "接收仓库里的新合并请求",
				en: "Receive new merge requests in the project"
			},
			hint: {
				zh: "打开后，没有 @ 智能体的新合并请求也会收到，由策略的接收表决定是否成为候选。",
				en: "New merge requests that do not mention the agent are received too, and the Policy's admission table decides whether they become candidates."
			}
		},
		{
			key: "observeComments",
			type: "switch",
			label: {
				zh: "接收仓库里的评论",
				en: "Receive comments in the project"
			},
			hint: {
				zh: "打开后，Issue 和合并请求上没有 @ 智能体的评论与代码评论也会收到，由策略的接收表决定是否成为候选。",
				en: "Comments and diff notes on issues and merge requests that do not mention the agent are received too, and the Policy's admission table decides whether they become candidates."
			}
		},
		{
			key: "observeCi",
			type: "switch",
			label: {
				zh: "接收工作分支的流水线",
				en: "Receive pipelines on the working branch"
			},
			hint: {
				zh: "打开后，工作分支最新流水线的失败和恢复会收到，由策略的接收表决定是否成为候选。",
				en: "Failures of the newest pipeline on the working branch, and its recovery, are received, and the Policy's admission table decides whether they become candidates."
			}
		}
	],
	facts: (deployment) => {
		const targets = deployment?.gitlabs ?? [];
		if (!targets.length) return {};
		const text = targets.map((target) => `@${target.login} · ${target.project} · ${target.branch}`).join("\n");
		return { cli: {
			zh: text,
			en: text
		} };
	},
	scope: ({ meta }, config) => {
		const row = scopeOf(meta);
		return {
			listened: true,
			observed: row !== void 0 && config[OBSERVED[row]],
			...row ? { row } : {}
		};
	},
	health: ["gitlab"],
	channel: {
		allowed: (address, config) => (address.target === "issue" || address.target === "mr") && /^[1-9]\d*$/.test(address.iid ?? "") && config.project !== "",
		send: sendGitLab,
		link: gitlabLink
	},
	threadContext: gitlabThreadContext,
	find: (query) => ({
		threads: gitlabLinks(query),
		terms: []
	}),
	policy: {
		schema: z.object({
			allowed: z.array(z.object({
				id: z.string().regex(/^[A-Za-z0-9_.-]+$/),
				name: z.string().trim().max(100).optional()
			}).strict()).default([]),
			bots: z.array(z.object({
				id: z.string().regex(/^[A-Za-z0-9_.-]+$/),
				name: z.string().trim().max(100).optional()
			}).strict()).optional()
		}).strict(),
		fields: [{
			key: "allowed",
			type: "rows",
			label: {
				zh: "能发起工作的 GitLab 账号",
				en: "GitLab accounts that may originate work"
			},
			columns: [{
				key: "id",
				type: "text",
				label: {
					zh: "账号",
					en: "Account"
				},
				pattern: "[A-Za-z0-9_.\\-]+"
			}, {
				key: "name",
				type: "text",
				label: {
					zh: "名字",
					en: "Name"
				},
				optional: true
			}]
		}, {
			key: "bots",
			type: "rows",
			label: {
				zh: "评论可以成为候选的机器人",
				en: "Bots whose comments may become candidates"
			},
			hint: {
				zh: "名单里的 GitLab 机器人账号的评论在来源收到时成为推断的候选，交给评估。它们不能发起明确的请求，也不能停止工单；其他机器人的评论不接收。",
				en: "A comment by a bot account on this list becomes an inferred candidate when the Source receives it. Such comments never make an explicit request or stop a ticket; other bots' comments are not admitted."
			},
			columns: [{
				key: "id",
				type: "text",
				label: {
					zh: "账号",
					en: "Account"
				},
				pattern: "[A-Za-z0-9_.\\-]+"
			}, {
				key: "name",
				type: "text",
				label: {
					zh: "名字",
					en: "Name"
				},
				optional: true
			}]
		}],
		explicit: {
			zh: "名单里的账号在 Issue、合并请求或评论里 @ 智能体的 GitLab 账号。",
			en: "An account on the list mentions the agent's GitLab account in an issue, merge request or comment."
		},
		rows(stored) {
			const config = GitLabConfigSchema.partial().parse(stored);
			const row = (id, label) => ({
				id,
				label,
				note: observedNote(config[OBSERVED[id]]),
				cells: {
					listedUnaddressed: !!config[OBSERVED[id]],
					unlistedAddressed: true,
					unlistedUnaddressed: !!config[OBSERVED[id]]
				}
			});
			return [
				row("issues", {
					zh: "新 Issue",
					en: "New issues"
				}),
				row("mergeRequests", {
					zh: "新合并请求",
					en: "New merge requests"
				}),
				row("comments", {
					zh: "评论",
					en: "Comments"
				}),
				{
					id: "ci",
					label: {
						zh: "工作分支的流水线",
						en: "Working-branch pipelines"
					},
					note: config.observeCi ? {
						zh: "接收",
						en: "Received"
					} : {
						zh: "不接收",
						en: "Not received"
					},
					cells: {
						listedUnaddressed: false,
						unlistedAddressed: false,
						unlistedUnaddressed: !!config.observeCi
					}
				}
			];
		}
	},
	environment: {
		variables: [
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_URL",
				description: {
					zh: "自建 GitLab 实例的浏览器地址，例如 https://gitlab.example.com",
					en: "Browser origin of the self-hosted GitLab instance, for example https://gitlab.example.com"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_HOST",
				description: {
					zh: "实例的主机名（含端口），传给 glab 的 --hostname",
					en: "Instance hostname (with port when present), for glab's --hostname"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_PROJECT",
				description: {
					zh: "项目完整路径，包含子组；可用来组成克隆地址，例如 $URL/$PROJECT.git",
					en: "Full project path including subgroups; forms a clone address such as $URL/$PROJECT.git"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_BRANCH",
				description: {
					zh: "来源的工作分支：新工单从这个分支开始，合并请求以它为基准",
					en: "The Source's working branch: new work starts from it and merge requests target it"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_ACCOUNT",
				description: {
					zh: "智能体的 GitLab 账号；glab 以它登录，所有 GitLab 操作都用 glab，不用其他账号或凭据",
					en: "The agent's GitLab account; glab is signed in to it, use glab for every GitLab operation and never another account or credential"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_COMMIT_EMAIL",
				description: {
					zh: "智能体账号的提交邮箱；提示词没有写明作者时用它提交",
					en: "Commit email of the agent's GitLab account; commit with it when the instructions name no author"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_IID",
				description: {
					zh: "接下工单的 Issue 或合并请求编号；工单不是从 GitLab 来的时为空",
					en: "IID of the GitLab issue or merge request that started the ticket; empty when the ticket did not start on GitLab"
				}
			},
			{
				key: "DSH_LLF_SUPERAGENT_GITLAB_TARGET",
				description: {
					zh: "这个 GitLab 项目的目标键，用于 gitlab/<target>/… 上下文资源路径；工单不是从 GitLab 来的时为空",
					en: "Target key of this GitLab project, used in gitlab/<target>/… context resource paths; empty when the ticket did not start on GitLab"
				}
			}
		],
		values: ({ deployment, trigger }) => {
			const targets = deployment.gitlabs ?? [];
			const dep = targets.find((target) => target.id === trigger?.meta.targetId) ?? targets[0];
			const gitlab = trigger?.source === "gitlab" && trigger.meta.target !== void 0 ? Number(trigger.meta.iid) || 0 : 0;
			return {
				DSH_LLF_SUPERAGENT_GITLAB_URL: dep?.webUrl ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_HOST: dep?.host ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_PROJECT: dep?.project ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_BRANCH: dep?.branch ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_ACCOUNT: dep?.login ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_COMMIT_EMAIL: dep?.email ?? "",
				DSH_LLF_SUPERAGENT_GITLAB_IID: gitlab ? String(gitlab) : "",
				DSH_LLF_SUPERAGENT_GITLAB_TARGET: dep && gitlab ? dep.id : ""
			};
		}
	}
};
const name = "llf-superagent-gitlab";
const inject = ["orchestrator"];
function apply(ctx) {
	ctx.effect(() => ctx.orchestrator.sources.register(gitlabKind), "gitlab: source kind");
	ctx.effect(() => {
		const source = sourceContext(ctx.orchestrator, gitlabKind);
		const controller = new AbortController();
		const running = watch(source, controller.signal).catch((error) => {
			source.report("gitlab", {
				state: "error",
				detail: String(error)
			});
		});
		return async () => {
			controller.abort();
			await running;
		};
	});
}
/** Returns an error health once `failures` consecutive polls fail; a single transient failure stays quiet. */
function pollFailure(failures, threshold, error) {
	return failures >= threshold ? health("error", "pollFailures", {
		count: String(failures),
		error: String(error)
	}) : void 0;
}
async function watch(ctx, signal) {
	await ctx.ready;
	if (!ctx.configured()) {
		ctx.report("gitlab", health("paused", "setupPending"));
		return;
	}
	if (!ctx.deployment.gitlabs?.length) {
		ctx.report("gitlab", health("paused", "gitlabUnset"));
		return;
	}
	let failures = 0;
	while (!signal.aborted) {
		if (!ctx.config("gitlab")) ctx.report("gitlab", health("paused", "sourceOff"));
		else try {
			await pollRound(ctx, signal);
			failures = 0;
		} catch (error) {
			failures += 1;
			const failed = pollFailure(failures, ctx.config("gitlab")?.failuresBeforeError ?? 1, error);
			if (!signal.aborted && failed) ctx.report("gitlab", failed);
		}
		await pause((ctx.config("gitlab")?.pollSeconds ?? 60) * 1e3, signal);
	}
}
const newRound = (signal) => ({
	started: (/* @__PURE__ */ new Date()).toISOString(),
	signal,
	tally: { skipped: 0 },
	failures: [],
	mrs: /* @__PURE__ */ new Map(),
	readThreads: /* @__PURE__ */ new Set()
});
const stopped = (ctx, round) => !!round.signal?.aborted || !ctx.config("gitlab");
const age = (at) => Date.parse(at ?? "");
const isFresh = (at, since) => {
	const time = age(at);
	return Number.isFinite(time) && time >= Date.parse(since);
};
/** One polling round: repository-wide issue/MR/comment observation, branch CI, tracked merge requests, then subscribed threads. */
async function pollRound(ctx, signal) {
	const round = newRound(signal);
	const config = ctx.config(SOURCE);
	const targets = ctx.deployment.gitlabs ?? [];
	if (!config || !targets.length) return;
	await pollRepository(ctx, round, config);
	await pollTicketMrs(ctx, signal, round);
	await pollThreads(ctx, signal, round);
	if (signal?.aborted) return;
	if (round.failures.length) throw new Error(`${round.failures.length} GitLab reads failed: ${round.failures.slice(0, 3).join("; ")}`);
	ctx.report("gitlab", {
		state: "ready",
		at: round.started,
		detail: `${targets.map((target) => `${target.project} @ ${target.branch}`).join("; ")}; next poll ≥ ${config.pollSeconds}s${round.tally.skipped ? `; ${round.tally.skipped} unreadable items skipped` : ""}`
	});
}
async function pollRepository(ctx, round, config) {
	for (const dep of ctx.deployment.gitlabs ?? []) {
		if (stopped(ctx, round)) return;
		try {
			await pollRepositoryTarget(ctx, round, config, dep);
		} catch (error) {
			if (!stopped(ctx, round)) round.failures.push(`${dep.project}: ${String(error)}`);
		}
	}
}
async function pollRepositoryTarget(ctx, round, config, dep) {
	for (const target of ["issue", "mr"]) {
		if (stopped(ctx, round)) return;
		try {
			await pollItems(ctx, round, config, target, dep);
		} catch (error) {
			if (!stopped(ctx, round)) round.failures.push(`${dep.project} ${target === "mr" ? "merge requests" : "issues"}: ${String(error)}`);
		}
	}
	if (!config.observeCi || !dep.jobsEnabled) {
		const seen = ctx.state.get(KV.gitlab.branchCi(dep.id));
		ctx.state.set(KV.gitlab.branchCi(dep.id), seen && { revision: seen.revision });
		return;
	}
	try {
		await pollBranchCi(ctx, round, dep);
	} catch (error) {
		if (!stopped(ctx, round)) round.failures.push(`${dep.project} branch CI: ${String(error)}`);
	}
}
/**
* Reads a bounded window of the project's issues or merge requests updated since the previous round. New descriptions
* are taken when their observation switch is on or they mention the agent; new non-system notes follow the same rule.
* The per-list cursor advances only after the entire list has been taken in.
*/
async function pollItems(ctx, round, config, target, dep) {
	const commands = ctx.commands.withSignal(round.signal);
	const checkpoint = target === "mr" ? KV.gitlab.mergeRequests(dep.id) : KV.gitlab.issues(dep.id);
	const since = ctx.state.get(checkpoint)?.since ?? round.started;
	const listed = await gitlabPages(commands, dep, target === "mr" ? MergeRequestSchema : IssueSchema, projectPath(dep, `/${target === "mr" ? "merge_requests" : "issues"}?state=all&updated_after=${encodeURIComponent(since)}&per_page=100&order_by=updated_at&sort=asc`), round.tally);
	for (const item of listed) {
		if (stopped(ctx, round)) throw new Error("The GitLab Source stopped during the poll");
		const iid = item.iid;
		const webUrl = item.web_url;
		if (target === "mr") {
			const mr = item;
			round.mrs.set(`${dep.id}:${iid}`, Promise.resolve(mr));
			await observeMergeRequest(ctx, mr, dep);
			if (isFresh(mr.created_at, since) && !sameName(mr.author.username, dep.login) && (config.observeMergeRequests || mentions(`${mr.title}\n${mr.description ?? ""}`, dep.login))) await ctx.receive(mergeRequestTrigger(mr, dep.login, dep.id));
			await intakeNotes(ctx, round, target, iid, webUrl, await gitlabDiscussions(commands, dep, "mr", iid, round.tally), since, dep, config.observeComments);
			nameThread(ctx, dep, target, iid, mr.title, webUrl);
		} else {
			const issue = item;
			if (isFresh(issue.created_at, since) && !sameName(issue.author.username, dep.login) && (config.observeIssues || mentions(`${issue.title}\n${issue.description ?? ""}`, dep.login))) await ctx.receive(issueTrigger(issue, dep.login, dep.id));
			await intakeNotes(ctx, round, target, iid, webUrl, await gitlabDiscussions(commands, dep, "issue", iid, round.tally), since, dep, config.observeComments);
			nameThread(ctx, dep, target, iid, issue.title, webUrl);
		}
	}
	ctx.state.set(checkpoint, { since: cursorAt(round.started) });
}
/** Takes in non-system notes newer than `since`: all of them when the surrounding scope observes them, otherwise only mentions. */
async function intakeNotes(ctx, round, target, iid, webUrl, discussions, since, dep, observeAll) {
	const { login } = dep;
	for (const discussionValue of discussions) {
		const discussion = z.looseObject({
			id: z.string(),
			notes: z.array(z.unknown())
		}).parse(discussionValue);
		const notes = validItems(NoteSchema, discussion.notes, round.tally).filter((note) => !note.system);
		for (let index = 0; index < notes.length; index++) {
			if (ctx.config("gitlab") === void 0) throw new Error("The GitLab Source stopped during the poll");
			const note = notes[index];
			const updated = note.updated_at ?? note.created_at;
			if (!isFresh(updated, since) || sameName(note.author.username, login)) continue;
			if (!observeAll && !mentions(note.body ?? "", login)) continue;
			const trigger = noteTrigger(note, dep.id, target, iid, discussion.id, webUrl, login, index > 0 ? notes[0].id : void 0);
			if (trigger.text && trigger.text.trim()) await ctx.receive(trigger);
		}
	}
}
function nameThread(ctx, dep, target, iid, title, url) {
	const thread = targetThreadKey(dep.id, target, iid);
	ctx.threads.patch(thread, {
		targetId: dep.id,
		title,
		url,
		number: iid,
		...target === "mr" ? { isMergeRequest: true } : {}
	});
	ctx.threads.describe(thread, {
		label: `${dep.project} ${target === "mr" ? "!" : "#"}${iid} ${title}`,
		url,
		facts: { number: {
			label: target === "mr" ? {
				zh: "合并请求",
				en: "Merge request"
			} : {
				zh: "Issue",
				en: "Issue"
			},
			value: `${target === "mr" ? "!" : "#"}${iid}`
		} }
	});
}
/** Polls the newest pipeline of the working branch and emits a Trigger only when failure state changes after the first observation. */
async function pollBranchCi(ctx, round, dep) {
	const pipeline = await latestBranchPipeline(ctx.commands.withSignal(round.signal), dep, dep.branch);
	const previous = ctx.state.get(KV.gitlab.branchCi(dep.id));
	const known = previous?.branch === dep.branch ? previous.failed : void 0;
	const status = pipeline?.status;
	const failed = pipeline ? status === "failed" || !!known && ![
		"success",
		"skipped",
		"manual",
		"failed"
	].includes(status ?? "") : known ?? false;
	let revision = previous?.revision ?? 0;
	if (known !== void 0 && known !== failed) {
		revision += 1;
		const summary = pipeline ? pipelineSummary(pipeline, dep.branch) : `CI recovered on ${dep.branch}: no pipeline remains.`;
		const url = pipeline?.web_url ?? `${dep.webUrl}/${dep.project}/-/pipelines`;
		await ctx.receive(pipelineTrigger(dep.id, dep.branch, pipeline?.sha ?? "", revision, summary, url));
	}
	if (pipeline) ctx.threads.describe(ciThreadKey(dep.id, dep.branch), {
		label: `${dep.project} CI on ${dep.branch}`,
		url: pipeline.web_url ?? void 0,
		facts: { ci: pipelineFact(pipeline) }
	});
	ctx.state.set(KV.gitlab.branchCi(dep.id), {
		branch: dep.branch,
		failed,
		revision,
		...pipeline ? { pipelineId: pipeline.id } : {}
	});
}
async function mergeRequestAt(ctx, round, dep, iid) {
	const key = `${dep.id}:${iid}`;
	let read = round.mrs.get(key);
	if (!read) {
		read = readMergeRequest(ctx.commands.withSignal(round.signal), dep, iid);
		round.mrs.set(key, read);
	}
	return read;
}
/** Polls the merge requests open tickets follow, reconciling each state with the Engine. */
async function pollTicketMrs(ctx, signal, round = newRound(signal)) {
	const seen = /* @__PURE__ */ new Map();
	for (const ref of ctx.tickets.open().flatMap((ticket) => mergeRequestsOf(ticket, true))) seen.set(`${ref.targetId}:${ref.iid}`, ref);
	for (const { targetId, iid } of seen.values()) {
		if (stopped(ctx, round)) return;
		const dep = ctx.deployment.gitlabs?.find((target) => target.id === targetId);
		if (!dep) {
			round.failures.push(`!${iid}: GitLab target ${targetId} is not configured`);
			continue;
		}
		try {
			await observeMergeRequest(ctx, await mergeRequestAt(ctx, round, dep, iid), dep);
		} catch (error) {
			if (!stopped(ctx, round)) round.failures.push(`${dep.project} !${iid}: ${String(error)}`);
		}
	}
}
/** Polls subscribed issue and merge request Threads not already read in this round; branch CI Threads carry their own Triggers. */
async function pollThreads(ctx, signal, round = newRound(signal)) {
	await pollThreads$1(ctx, SOURCE, () => stopped(ctx, round), async (thread) => {
		try {
			await pollThread(ctx, round, thread);
		} catch (error) {
			if (stopped(ctx, round)) throw error;
			round.failures.push(`${thread.key}: ${String(error)}`);
			throw error;
		}
	}, (thread) => /^[0-9a-f]{12}:ci:/.test(thread.ref.id) || thread.ref.id.startsWith("ci:") || round.readThreads.has(thread.key));
}
async function pollThread(ctx, round, thread) {
	if (/^[0-9a-f]{12}:ci:/.test(thread.ref.id) || thread.ref.id.startsWith("ci:")) return;
	const match = /^([0-9a-f]{12}):(issue|mr):([1-9]\d*)$/.exec(thread.ref.id);
	if (!match) throw new Error("Subscribed thread has no GitLab issue or merge request");
	const target = match[2];
	const iid = Number(match[3]);
	const dep = ctx.deployment.gitlabs?.find((item) => item.id === match[1]);
	if (!dep) throw new Error("The GitLab Source has no configured account for this Thread");
	round.readThreads.add(thread.key);
	const checkpoint = KV.gitlab.threadCursor(thread.ref.id);
	const since = ctx.state.get(checkpoint) ?? thread.createdAt;
	if (target === "mr") await observeMergeRequest(ctx, await mergeRequestAt(ctx, round, dep, iid), dep);
	const discussions = await gitlabDiscussions(ctx.commands.withSignal(round.signal), dep, target, iid, round.tally);
	const webUrl = target === "mr" ? `${dep.webUrl}/${dep.project}/-/merge_requests/${iid}` : `${dep.webUrl}/${dep.project}/-/issues/${iid}`;
	await intakeNotes(ctx, round, target, iid, typeof thread.meta.url === "string" ? thread.meta.url : webUrl, discussions, since, dep, true);
	ctx.state.set(checkpoint, cursorAt(round.started));
}
//#endregion
export { apply, gitlabKind, inject, name, pollFailure, pollRound, pollThreads, pollTicketMrs };
