import { F as sameName, P as escapeRegExp, R as key, U as liveTicket, j as validItems, m as gitlabTargetId } from "./poll-BW1D_2hg.js";
import { s as ticketBranch } from "./github-pull-D1P4PsO_.js";
import { z } from "zod";
//#region src/sources/gitlab-trigger.ts
/** Normalizes self-hosted GitLab issues, merge requests, discussions, notes and pipelines into domain Triggers. */
const SOURCE = "gitlab";
const targetThread = (targetId, target, iid) => `${targetId}:${target}:${iid}`;
const targetThreadKey = (targetId, target, iid) => `${SOURCE}:${targetId}:${target}:${iid}`;
const mergeRequestThreadKey = (targetId, iid) => `${SOURCE}:${targetId}:mr:${iid}`;
const ciThreadKey = (targetId, branch) => `${SOURCE}:${targetId}:ci:${branch}`;
const gitlabPage = (deployment, target, iid) => `${deployment.webUrl}/${deployment.project}/-/${target === "mr" ? "merge_requests" : "issues"}/${iid}`;
/** GitLab reply address: an issue or merge request conversation, or the discussion an inline note belongs to. */
const gitlabChannel = (targetId, target, iid, url, discussionId) => ({
	source: SOURCE,
	thread: targetThreadKey(targetId, target, iid),
	address: {
		targetId,
		target,
		iid: String(iid),
		...discussionId ? { discussionId } : {},
		...url ? { url } : {}
	}
});
/** A GitLab user; bot and service accounts are never treated as people. */
const GitLabUserSchema = z.looseObject({
	id: z.number().optional(),
	username: z.string(),
	name: z.string().nullish(),
	bot: z.boolean().optional(),
	user_type: z.string().nullish()
});
const isHumanGitLabUser = (user) => !user.bot && (!user.user_type || user.user_type === "human" || user.user_type === "User");
const NotePositionSchema = z.looseObject({
	position_type: z.string().nullish(),
	new_path: z.string().nullish(),
	old_path: z.string().nullish(),
	new_line: z.number().nullish(),
	old_line: z.number().nullish()
});
/** A note returned by GitLab's discussions API; merge request diff notes carry a `DiffNote` type and position. */
const NoteSchema = z.looseObject({
	id: z.number().int(),
	body: z.string().nullish(),
	author: GitLabUserSchema,
	created_at: z.string().nullish(),
	updated_at: z.string().nullish(),
	system: z.boolean().optional(),
	type: z.string().nullish(),
	position: NotePositionSchema.nullish(),
	resolvable: z.boolean().nullish(),
	resolved: z.boolean().nullish()
});
const DiscussionSchema = z.looseObject({
	id: z.string(),
	individual_note: z.boolean().optional(),
	notes: z.array(z.unknown())
});
const IssueSchema = z.looseObject({
	id: z.number(),
	iid: z.number().int(),
	project_id: z.number().optional(),
	title: z.string(),
	description: z.string().nullish(),
	state: z.string(),
	author: GitLabUserSchema,
	created_at: z.string(),
	updated_at: z.string(),
	web_url: z.string(),
	confidential: z.boolean().optional()
});
const PipelineSchema = z.looseObject({
	id: z.number().int(),
	sha: z.string(),
	ref: z.string(),
	status: z.string(),
	web_url: z.string().nullish(),
	created_at: z.string().nullish(),
	updated_at: z.string().nullish()
});
const MergeRequestSchema = z.looseObject({
	id: z.number(),
	iid: z.number().int(),
	project_id: z.number().optional(),
	title: z.string(),
	description: z.string().nullish(),
	state: z.string(),
	author: GitLabUserSchema,
	created_at: z.string(),
	updated_at: z.string(),
	web_url: z.string(),
	source_branch: z.string(),
	target_branch: z.string().optional(),
	source_project_id: z.number().optional(),
	sha: z.string().nullish(),
	merged_at: z.string().nullish(),
	closed_at: z.string().nullish(),
	head_pipeline: PipelineSchema.nullish()
});
const mentions = (text, username) => new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(username)}(?![a-zA-Z0-9_-])`, "i").test(text);
const author = (user, agent) => ({
	actor: {
		source: SOURCE,
		id: user.username
	},
	human: isHumanGitLabUser(user) && !sameName(user.username, agent)
});
function issueTrigger(issue, agent, targetId) {
	const body = issue.description ?? "";
	return {
		id: key("gitlab-issue", targetId, String(issue.iid)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: targetThread(targetId, "issue", issue.iid)
		}],
		...author(issue.author, agent),
		at: issue.created_at,
		text: `${issue.title}\n\n${body}`,
		...mentions(body, agent) ? { addressed: "mention" } : {},
		channel: gitlabChannel(targetId, "issue", issue.iid, issue.web_url),
		url: issue.web_url,
		meta: {
			kind: "issue",
			target: "issue",
			targetId,
			iid: issue.iid,
			issueAuthor: issue.author.username
		}
	};
}
function mergeRequestTrigger(mr, agent, targetId) {
	const body = mr.description ?? "";
	return {
		id: key("gitlab-mr", targetId, String(mr.iid)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: targetThread(targetId, "mr", mr.iid)
		}],
		...author(mr.author, agent),
		at: mr.created_at,
		text: `${mr.title}\n\n${body}`,
		...mentions(body, agent) ? { addressed: "mention" } : {},
		channel: gitlabChannel(targetId, "mr", mr.iid, mr.web_url),
		url: mr.web_url,
		meta: {
			kind: "mr",
			target: "mr",
			targetId,
			iid: mr.iid,
			isMergeRequest: true,
			mrAuthor: mr.author.username,
			sourceBranch: mr.source_branch,
			...mr.target_branch ? { targetBranch: mr.target_branch } : {}
		}
	};
}
/** Formats the file and line of a merge request diff note, which GitLab gives as a position instead of a diff hunk. */
function notePlace(note) {
	const position = note.position;
	if (!position) return "";
	const path = position.new_path ?? position.old_path ?? "";
	const line = position.new_line ?? position.old_line;
	return path ? `${path}${line != null ? `:${line}` : ""}` : "";
}
function noteKind(note) {
	return note.type === "DiffNote" || note.position ? "inline" : "conversation";
}
/** Builds a Trigger for one non-system note of an issue or merge request discussion. */
function noteTrigger(note, targetId, target, iid, discussionId, webUrl, agent, replyTo) {
	const kind = noteKind(note);
	const place = kind === "inline" ? notePlace(note) : "";
	const updated = note.updated_at ?? note.created_at ?? (/* @__PURE__ */ new Date()).toISOString();
	const url = `${webUrl}#note_${note.id}`;
	return {
		id: key("gitlab-note", targetId, target, String(iid), String(note.id), updated),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: targetThread(targetId, target, iid)
		}],
		...author(note.author, agent),
		at: updated,
		text: [place, note.body ?? ""].filter(Boolean).join("\n\n"),
		...mentions(note.body ?? "", agent) ? { addressed: "mention" } : {},
		channel: gitlabChannel(targetId, target, iid, url, discussionId),
		url,
		meta: {
			kind,
			target,
			targetId,
			iid,
			noteId: note.id,
			discussionId,
			...replyTo ? { inReplyTo: replyTo } : {},
			...kind === "inline" ? {
				path: note.position?.new_path ?? note.position?.old_path ?? "",
				line: note.position?.new_line ?? note.position?.old_line ?? null
			} : {}
		}
	};
}
/** Builds a Trigger for a pipeline transition on the configured working branch; it has no conversation to reply to. */
function pipelineTrigger(targetId, branch, sha, revision, summary, url) {
	return {
		id: key("gitlab-ci", targetId, `branch:${branch}`, String(revision)),
		source: SOURCE,
		threads: [{
			source: SOURCE,
			id: `${targetId}:ci:${branch}`
		}],
		actor: {
			source: SOURCE,
			id: ""
		},
		human: false,
		at: (/* @__PURE__ */ new Date()).toISOString(),
		text: summary,
		url,
		meta: {
			ci: true,
			targetId,
			branch,
			sha,
			revision
		}
	};
}
/** Recognizes a GitLab issue or merge request URL (optionally with a note anchor) and maps it to its Thread keys. */
function gitlabLinks(query) {
	const keys = [];
	const direct = /^gitlab:([0-9a-f]{12}):(issue|mr):(\d+)$/.exec(query.trim());
	if (direct) keys.push(`${SOURCE}:${direct[1]}:${direct[2]}:${direct[3]}`);
	const url = /^https?:\/\/([^/\s]+)\/(.+?)\/-\/(issues|merge_requests)\/(\d+)(?:[/?#].*)?$/i.exec(query.trim());
	if (url) {
		const type = url[3].toLowerCase() === "issues" ? "issue" : "mr";
		keys.push(`${SOURCE}:${gitlabTargetId(url[1], decodeURIComponent(url[2]))}:${type}:${url[4]}`);
	}
	return keys;
}
//#endregion
//#region src/sources/gitlab-api.ts
const args = (method, path, extra = []) => [
	"api",
	path,
	"--method",
	method,
	...extra
];
const env = (dep) => ({ GITLAB_HOST: dep.host });
const parse = (raw) => raw.trim() ? JSON.parse(raw) : void 0;
/** Paths are built from the numeric project ID resolved at setup; callers never splice user text into the host or project. */
const projectPath = (dep, suffix) => `projects/${dep.projectId}${suffix}`;
/** Reads one GitLab API resource and validates its JSON shape. */
async function gitlabGet(commands, dep, schema, path) {
	return schema.parse(parse(await commands.run(dep.cli, args("GET", path), void 0, env(dep))));
}
/** Reads every page of a GitLab API list through `glab api --paginate`, skipping malformed items and counting them in `tally`. */
async function gitlabPages(commands, dep, schema, path, tally) {
	const raw = await commands.run(dep.cli, [...args("GET", path), "--paginate"], void 0, env(dep));
	const value = parse(raw);
	if (!Array.isArray(value)) throw new Error("GitLab returned a non-list response");
	return validItems(schema, value, tally);
}
/** Posts a form-encoded note through `glab api`, returning its validated JSON body. */
async function gitlabPost(commands, dep, schema, path, fields) {
	const extra = Object.entries(fields).flatMap(([name, value]) => ["--raw-field", `${name}=${value}`]);
	return schema.parse(parse(await commands.run(dep.cli, args("POST", path, extra), void 0, env(dep))));
}
/** Reads a complete discussions list for an issue or merge request. */
async function gitlabDiscussions(commands, dep, target, iid, tally) {
	return gitlabPages(commands, dep, DiscussionSchema, projectPath(dep, `/${target === "mr" ? "merge_requests" : "issues"}/${iid}/discussions?per_page=100`), tally);
}
//#endregion
//#region src/sources/gitlab-read.ts
const RUNNING = /* @__PURE__ */ new Set([
	"created",
	"waiting_for_resource",
	"preparing",
	"pending",
	"running",
	"scheduled"
]);
const FAILED = /* @__PURE__ */ new Set(["failed"]);
const isRunning = (status) => RUNNING.has(status);
const isFailed = (status) => FAILED.has(status);
/** Thread fact for a branch pipeline: failed first, then unfinished, otherwise its actual state. */
function pipelineFact(pipeline) {
	if (!pipeline) return {
		label: "CI",
		value: {
			zh: "暂无流水线",
			en: "no pipeline"
		}
	};
	if (isFailed(pipeline.status)) return {
		label: {
			zh: "CI 失败",
			en: "CI failed"
		},
		value: pipeline.status,
		problem: true
	};
	if (isRunning(pipeline.status)) return {
		label: {
			zh: "CI 进行中",
			en: "CI running"
		},
		value: pipeline.status
	};
	if (pipeline.status === "success") return {
		label: "CI",
		value: {
			zh: "通过",
			en: "passed"
		}
	};
	return {
		label: "CI",
		value: pipeline.status
	};
}
/** Human-readable pipeline summary for a CI Trigger, named the way the GitLab UI names pipelines. */
function pipelineSummary(pipeline, branch) {
	const at = `on ${branch} at ${pipeline.sha.slice(0, 7)}`;
	return `${pipeline.status === "failed" ? `CI failed ${at}: pipeline #${pipeline.id} failed` : pipeline.status === "success" ? `CI passed ${at}: pipeline #${pipeline.id} succeeded` : `CI ${pipeline.status} ${at}: pipeline #${pipeline.id}`}\nRead the target project through glab or its gitlab/ resources to inspect the pipeline ${pipeline.id}.`;
}
/** Reads the newest pipeline of a branch, if any. */
async function latestBranchPipeline(commands, dep, branch) {
	return (await gitlabGet(commands, dep, PipelineSchema.array(), projectPath(dep, `/pipelines?ref=${encodeURIComponent(branch)}&per_page=1&order_by=updated_at&sort=desc`)))[0];
}
function noteMessage(note, inline, replyTo) {
	const path = note.position?.new_path ?? note.position?.old_path;
	const line = note.position?.new_line ?? note.position?.old_line;
	const place = inline ? notePlace(note) : "";
	return {
		id: String(note.id),
		from: note.author.username,
		at: note.created_at ?? note.updated_at ?? "",
		text: [place, note.body ?? ""].filter(Boolean).join("\n\n"),
		...!isHumanGitLabUser(note.author) ? { bot: true } : {},
		...replyTo !== void 0 && replyTo !== note.id ? { reply_to: String(replyTo) } : {},
		...path ? {
			path,
			...line != null ? { line } : {}
		} : {}
	};
}
function notesOf(discussions, inline) {
	return discussions.flatMap((discussion) => {
		const usable = discussion.notes.flatMap((value) => {
			const parsed = NoteSchema.safeParse(value);
			return parsed.success && !parsed.data.system ? [parsed.data] : [];
		});
		return usable.map((note, index) => ({
			note,
			replyTo: index ? usable[0]?.id : void 0
		}));
	}).sort((a, b) => (a.note.created_at ?? "").localeCompare(b.note.created_at ?? "")).map(({ note, replyTo }) => noteMessage(note, inline, replyTo));
}
function describeIssue(issue) {
	return {
		id: issue.web_url,
		from: issue.author.username,
		at: issue.created_at,
		text: `${issue.title}\n\n${issue.description ?? ""}`,
		...!isHumanGitLabUser(issue.author) ? { bot: true } : {},
		url: issue.web_url
	};
}
function describeMergeRequest(mr) {
	return {
		id: mr.web_url,
		from: mr.author.username,
		at: mr.created_at,
		text: `${mr.title}\n\n${mr.description ?? ""}`,
		...!isHumanGitLabUser(mr.author) ? { bot: true } : {},
		url: mr.web_url
	};
}
/**
* Context reader for a GitLab Trigger: an inline diff discussion, the issue or merge request description followed by
* all conversations, or the single message a pipeline Trigger carries.
*/
const gitlabThreadContext = {
	messageId: (trigger) => trigger.meta.noteId != null ? String(trigger.meta.noteId) : trigger.url ?? "",
	read: async (commands, trigger, part, _cursor) => {
		if (typeof trigger.meta.branch === "string") {
			const message = {
				id: trigger.url ?? trigger.id,
				from: "CI",
				at: trigger.at,
				text: trigger.text,
				bot: true
			};
			return {
				messages: [message],
				body: {
					status: "branch_ci",
					messages: [message]
				},
				status: "branch_ci"
			};
		}
		const dep = commands.deployment.gitlabs?.find((target) => target.id === trigger.meta.targetId) ?? (commands.deployment.gitlabs?.length === 1 ? commands.deployment.gitlabs[0] : void 0);
		if (!dep) throw new Error("The GitLab Source has no configured account");
		const target = trigger.meta.target === "mr" ? "mr" : "issue";
		const iid = Number(trigger.meta.iid);
		if (trigger.meta.kind === "inline" && typeof trigger.meta.discussionId === "string") {
			const discussion = (await gitlabDiscussions(commands, dep, target, iid)).find((item) => item.id === trigger.meta.discussionId);
			const messages = discussion ? notesOf([discussion], true) : [];
			const read = part === "thread" ? messages : messages.slice(0, 1);
			return {
				messages: read,
				body: {
					status: "review_thread",
					messages: read
				},
				status: "review_thread"
			};
		}
		const discussions = await gitlabDiscussions(commands, dep, target, iid);
		const messages = [target === "mr" ? describeMergeRequest(await gitlabGet(commands, dep, MergeRequestSchema, projectPath(dep, `/merge_requests/${iid}`))) : describeIssue(await gitlabGet(commands, dep, IssueSchema, projectPath(dep, `/issues/${iid}`))), ...notesOf(discussions, target === "mr")];
		return {
			messages,
			body: { messages }
		};
	}
};
const PAGE = 20;
function pageOf(resource, messages, page) {
	const start = (page - 1) * PAGE;
	return {
		messages: messages.slice(start, start + PAGE),
		...start + PAGE < messages.length ? { next_resource: `${resource}/${page + 1}` } : {}
	};
}
/** Reads a GitLab issue, merge request, their notes by page, or one inline discussion as model-facing messages. */
async function readGitLab(commands, resource) {
	const header = /^gitlab\/([0-9a-f]{12})\/(issues|merge_requests)\/([1-9]\d*)(?:\/(notes)\/([1-9]\d*)|(\/discussions)\/([^/]+))?$/.exec(resource);
	if (!header) throw new Error("Use gitlab/<target>/issues/<iid> or gitlab/<target>/merge_requests/<iid>, or append /notes/<page> or /discussions/<id>; the target is DSH_LLF_SUPERAGENT_GITLAB_TARGET");
	const [, targetId, area, rawIid, , rawPage, , rawDiscussion] = header;
	const target = area === "merge_requests" ? "mr" : "issue";
	const iid = Number(rawIid);
	const config = commands.deployment.gitlabs?.find((target) => target.id === targetId);
	if (!config) throw new Error("The GitLab Source has no configured account");
	const tally = { skipped: 0 };
	if (rawDiscussion !== void 0) {
		const discussion = (await gitlabDiscussions(commands, config, target, iid, tally)).find((item) => item.id === decodeURIComponent(rawDiscussion));
		if (!discussion) throw new Error("No GitLab discussion has that id");
		const inline = discussion.notes.some((note) => {
			const parsed = NoteSchema.safeParse(note);
			return parsed.success && noteKind(parsed.data) === "inline";
		});
		return { messages: notesOf([discussion], inline) };
	}
	const allNotes = notesOf(await gitlabDiscussions(commands, config, target, iid, tally), target === "mr");
	if (rawPage !== void 0) return {
		...pageOf(`gitlab/${targetId}/${area}/${iid}/notes`, allNotes, Number(rawPage)),
		...tally.skipped ? { skipped: tally.skipped } : {}
	};
	if (target === "mr") {
		const mr = await gitlabGet(commands, config, MergeRequestSchema, projectPath(config, `/merge_requests/${iid}`));
		return {
			iid: mr.iid,
			number: mr.iid,
			title: mr.title,
			state: mr.state,
			source_branch: mr.source_branch,
			target_branch: mr.target_branch,
			...mr.merged_at ? { merged: true } : {},
			...describeMergeRequest(mr)
		};
	}
	const issue = await gitlabGet(commands, config, IssueSchema, projectPath(config, `/issues/${iid}`));
	return {
		iid: issue.iid,
		number: issue.iid,
		title: issue.title,
		state: issue.state,
		...describeIssue(issue)
	};
}
//#endregion
//#region src/sources/gitlab-mr.ts
/** GitLab merge request binding, lifecycle observation, and terminal notices. */
const MR_THREAD = /^gitlab:([0-9a-f]{12}):mr:(\d+)$/;
/** Reads one merge request of the given GitLab project target. */
async function readMergeRequest(commands, dep, iid) {
	return gitlabGet(commands, dep, MergeRequestSchema, projectPath(dep, `/merge_requests/${iid}`));
}
/** Merge request IIDs a ticket follows, with the project target each belongs to, optionally only those still open. */
function mergeRequestsOf(ticket, open = false) {
	return (ticket.follows ?? []).filter((item) => !open || !item.closed).flatMap((item) => {
		const match = MR_THREAD.exec(item.thread);
		return match ? [{
			targetId: match[1],
			iid: Number(match[2])
		}] : [];
	});
}
/** The GitLab project a ticket works on, from its origin trigger or its followed merge requests; a single-target deployment is the fallback. */
function gitlabTargetForTicket(ctx, ticketId) {
	const ticket = ctx.tickets.get(ticketId);
	if (!ticket) return void 0;
	const targets = ctx.deployment.gitlabs ?? [];
	const origin = ctx.triggers.get(ticket.origin.triggerId);
	if (origin?.source === "gitlab" && typeof origin.meta.targetId === "string") return targets.find((target) => target.id === origin.meta.targetId);
	const ref = mergeRequestsOf(ticket).at(-1);
	if (ref) return targets.find((target) => target.id === ref.targetId);
	return targets.length === 1 ? targets[0] : void 0;
}
/** True when the merge request was opened by the agent account from a branch in the configured project (not a fork). */
const agentMergeRequest = (mr, dep) => sameName(mr.author.username, dep.login) && (mr.source_project_id === void 0 || mr.source_project_id === dep.projectId);
/** `merged`, `closed`, or undefined while the merge request is still open. */
function mergeRequestEnd(mr) {
	if (mr.state === "merged" || mr.merged_at) return "merged";
	return mr.state === "closed" ? "closed" : void 0;
}
/**
* Validates and binds an open merge request to a ticket when it is the ticket's origin MR or an agent-authored MR on the
* ticket's branch, keeping at most one active ticket per project target and MR. Returns an error message when refused.
*/
function claimMergeRequest(ctx, ticketId, mr, dep) {
	const ticket = ctx.tickets.get(ticketId);
	if (!ticket || !liveTicket(ticket)) return "Ticket ended because its merge request was closed";
	const source = ctx.triggers.get(ticket.origin.triggerId);
	const started = source?.source === "gitlab" && source.meta.targetId === dep.id && source.meta.target === "mr" && source.meta.iid === mr.iid;
	const opened = agentMergeRequest(mr, dep) && ticketBranch(ticket, mr.source_branch);
	if (!started && !opened) return `Merge request does not belong to this ticket: use the source MR or an MR by ${dep.login} from a branch whose last path segment is DSH_LLF_SUPERAGENT_NAME; omit mr_number when no MR exists`;
	const owner = ctx.tickets.open().find((item) => mergeRequestsOf(item, true).some((ref) => ref.targetId === dep.id && ref.iid === mr.iid));
	if (owner && owner.id !== ticketId) return "Merge request already belongs to another active ticket";
	const follow = ticket.follows?.find((item) => item.thread === mergeRequestThreadKey(dep.id, mr.iid));
	if (!mergeRequestEnd(mr) && (!follow || follow.closed || opened && !follow.own)) bind(ctx, ticketId, mr, opened, dep.id);
}
/**
* Reconciles a polled merge request's state with bound or branch-matching tickets and reports a close or merge to the Engine.
* An open agent MR auto-binds to the single live ticket on its branch unless that ticket already follows another open MR.
*/
async function observeMergeRequest(ctx, mr, dep) {
	const outcome = mergeRequestEnd(mr);
	if (outcome) closeMergeRequest(ctx, mr, outcome, dep.id);
	else {
		const candidates = agentMergeRequest(mr, dep) ? ctx.tickets.open().filter((ticket) => ticketBranch(ticket, mr.source_branch)) : [];
		const ticket = candidates.length === 1 ? candidates[0] : void 0;
		const reopened = ticket?.follows?.some((item) => item.thread === mergeRequestThreadKey(dep.id, mr.iid) && item.closed);
		if (ticket && (reopened || mergeRequestsOf(ticket, true).every((ref) => ref.targetId === dep.id && ref.iid === mr.iid))) claimMergeRequest(ctx, ticket.id, mr, dep);
	}
	return !!outcome;
}
function bind(ctx, ticketId, mr, own, targetId) {
	ctx.atomic(() => {
		const thread = mergeRequestThreadKey(targetId, mr.iid);
		ctx.tickets.bindThread(ticketId, {
			source: SOURCE,
			id: targetThread(targetId, "mr", mr.iid)
		}, own);
		ctx.threads.patch(thread, {
			targetId,
			number: mr.iid,
			isMergeRequest: true,
			url: mr.web_url,
			mrAuthor: mr.author.username,
			title: mr.title
		});
	});
}
function closeMergeRequest(ctx, mr, outcome, targetId) {
	if (!ctx.tickets.open().some((ticket) => mergeRequestsOf(ticket, true).some((ref) => ref.targetId === targetId && ref.iid === mr.iid))) return;
	const at = outcome === "merged" ? mr.merged_at ?? null : mr.closed_at ?? null;
	ctx.tickets.threadClosed({
		source: SOURCE,
		id: targetThread(targetId, "mr", mr.iid)
	}, outcome, at ?? (/* @__PURE__ */ new Date()).toISOString());
}
/** Idempotent terminal notices for non-GitLab channels when a ticket following a merge request ends with it. */
function mrEndNotices(ticket, request, gitlabs) {
	const outcome = ticket.ended?.outcome;
	const follows = (ticket.follows ?? []).filter((item) => item.closed && MR_THREAD.test(item.thread));
	const latest = (items) => items.sort((a, b) => b.closed.at.localeCompare(a.closed.at))[0];
	const follow = latest(follows.filter((item) => item.own)) ?? latest(follows);
	if (outcome !== "merged" && outcome !== "closed" || !follow) return [];
	const [, matchTarget, rawNumber] = MR_THREAD.exec(follow.thread);
	const targetId = matchTarget;
	const number = Number(rawNumber);
	const gitlab = gitlabs.find((target) => target.id === targetId);
	if (!gitlab) return [];
	const url = gitlabPage(gitlab, "mr", number);
	const text = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request) ? outcome === "merged" ? `[MR !${number}](${url}) 已合并。` : `[MR !${number}](${url}) 已关闭，未合并。` : outcome === "merged" ? `[MR !${number}](${url}) has merged.` : `[MR !${number}](${url}) was closed without merging.`;
	return ticket.channels.filter((channel) => channel.source !== SOURCE).map((channel) => ({
		id: key("mr-terminal", targetId, String(number), channel.source, JSON.stringify(channel.address), outcome),
		channel,
		text,
		kind: "notice",
		ticketId: ticket.id
	}));
}
//#endregion
export { issueTrigger as C, pipelineTrigger as D, noteTrigger as E, targetThreadKey as O, gitlabPage as S, mergeRequestTrigger as T, MergeRequestSchema as _, observeMergeRequest as a, ciThreadKey as b, latestBranchPipeline as c, readGitLab as d, gitlabDiscussions as f, IssueSchema as g, projectPath as h, mrEndNotices as i, pipelineFact as l, gitlabPost as m, gitlabTargetForTicket as n, readMergeRequest as o, gitlabPages as p, mergeRequestsOf as r, gitlabThreadContext as s, claimMergeRequest as t, pipelineSummary as u, NoteSchema as v, mentions as w, gitlabLinks as x, SOURCE as y };
