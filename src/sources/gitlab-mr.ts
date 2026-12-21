/** GitLab merge request binding, lifecycle observation, and terminal notices. */
import { key, liveTicket, type Follow, type OutboundMessage, type Ticket } from '../core/index.ts'
import type { GitLabDeployment } from '../deployment.ts'
import { sameName } from '../infra/text.ts'
import { gitlabGet, projectPath } from './gitlab-api.ts'
import { gitlabPage, mergeRequestThreadKey, MergeRequestSchema, SOURCE, targetThread, type GitLabMergeRequest } from './gitlab-trigger.ts'
import { ticketBranch } from './github-pull.ts'
import type { SourceContext } from './host.ts'

const MR_THREAD = /^gitlab:([0-9a-f]{12}):mr:(\d+)$/
export interface GitLabMergeRequestRef { targetId: string; iid: number }
/** Reads one merge request of the given GitLab project target. */
export async function readMergeRequest(commands: SourceContext['commands'], dep: GitLabDeployment, iid: number): Promise<GitLabMergeRequest> {
  return gitlabGet(commands, dep, MergeRequestSchema, projectPath(dep, `/merge_requests/${iid}`))
}
/** Merge request IIDs a ticket follows, with the project target each belongs to, optionally only those still open. */
export function mergeRequestsOf(ticket: Pick<Ticket, 'follows'>, open = false): GitLabMergeRequestRef[] {
  return (ticket.follows ?? []).filter(item => !open || !item.closed).flatMap(item => {
    const match = MR_THREAD.exec(item.thread)
    return match ? [{ targetId: match[1]!, iid: Number(match[2]) }] : []
  })
}
export const mergeRequestOf = (ticket: Pick<Ticket, 'follows'>): GitLabMergeRequestRef | undefined =>
  mergeRequestsOf(ticket, true).at(-1) ?? mergeRequestsOf(ticket).at(-1)
/** The GitLab project a ticket works on, from its origin trigger or its followed merge requests; a single-target deployment is the fallback. */
export function gitlabTargetForTicket(ctx: Pick<SourceContext, 'deployment' | 'tickets' | 'triggers'>, ticketId: string): GitLabDeployment | undefined {
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket) return undefined
  const targets = ctx.deployment.gitlabs ?? []
  const origin = ctx.triggers.get(ticket.origin.triggerId)
  if (origin?.source === SOURCE && typeof origin.meta.targetId === 'string') return targets.find(target => target.id === origin.meta.targetId)
  const ref = mergeRequestsOf(ticket).at(-1)
  if (ref) return targets.find(target => target.id === ref.targetId)
  return targets.length === 1 ? targets[0] : undefined
}
/** True when the merge request was opened by the agent account from a branch in the configured project (not a fork). */
export const agentMergeRequest = (mr: Pick<GitLabMergeRequest, 'author' | 'source_project_id'>,
  dep: Pick<GitLabDeployment, 'login' | 'projectId'>): boolean =>
  sameName(mr.author.username, dep.login) && (mr.source_project_id === undefined || mr.source_project_id === dep.projectId)
/** `merged`, `closed`, or undefined while the merge request is still open. */
export function mergeRequestEnd(mr: Pick<GitLabMergeRequest, 'state' | 'merged_at'>): 'merged' | 'closed' | undefined {
  if (mr.state === 'merged' || mr.merged_at) return 'merged'
  return mr.state === 'closed' ? 'closed' : undefined
}
/**
 * Validates and binds an open merge request to a ticket when it is the ticket's origin MR or an agent-authored MR on the
 * ticket's branch, keeping at most one active ticket per project target and MR. Returns an error message when refused.
 */
export function claimMergeRequest(ctx: SourceContext, ticketId: string, mr: GitLabMergeRequest, dep: GitLabDeployment): string | undefined {
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket || !liveTicket(ticket)) return 'Ticket ended because its merge request was closed'
  const source = ctx.triggers.get(ticket.origin.triggerId)
  const started = source?.source === SOURCE && source.meta.targetId === dep.id && source.meta.target === 'mr' && source.meta.iid === mr.iid
  const opened = agentMergeRequest(mr, dep) && ticketBranch(ticket, mr.source_branch)
  if (!started && !opened) {
    return `Merge request does not belong to this ticket: use the source MR or an MR by ${dep.login} from a branch whose last path segment is DSH_LLF_SUPERAGENT_NAME; omit mr_number when no MR exists`
  }
  const owner = ctx.tickets.open().find(item => mergeRequestsOf(item, true).some(ref => ref.targetId === dep.id && ref.iid === mr.iid))
  if (owner && owner.id !== ticketId) return 'Merge request already belongs to another active ticket'
  const follow = ticket.follows?.find(item => item.thread === mergeRequestThreadKey(dep.id, mr.iid))
  if (!mergeRequestEnd(mr) && (!follow || follow.closed || (opened && !follow.own))) bind(ctx, ticketId, mr, opened, dep.id)
  return undefined
}
/**
 * Reconciles a polled merge request's state with bound or branch-matching tickets and reports a close or merge to the Engine.
 * An open agent MR auto-binds to the single live ticket on its branch unless that ticket already follows another open MR.
 */
export async function observeMergeRequest(ctx: SourceContext, mr: GitLabMergeRequest, dep: GitLabDeployment): Promise<boolean> {
  const outcome = mergeRequestEnd(mr)
  if (outcome) closeMergeRequest(ctx, mr, outcome, dep.id)
  else {
    const candidates = agentMergeRequest(mr, dep) ? ctx.tickets.open().filter(ticket => ticketBranch(ticket, mr.source_branch)) : []
    const ticket = candidates.length === 1 ? candidates[0]! : undefined
    const reopened = ticket?.follows?.some(item => item.thread === mergeRequestThreadKey(dep.id, mr.iid) && item.closed)
    if (ticket && (reopened || mergeRequestsOf(ticket, true).every(ref => ref.targetId === dep.id && ref.iid === mr.iid))) claimMergeRequest(ctx, ticket.id, mr, dep)
  }
  return !!outcome
}
function bind(ctx: SourceContext, ticketId: string, mr: GitLabMergeRequest, own: boolean, targetId: string): void {
  ctx.atomic(() => {
    const thread = mergeRequestThreadKey(targetId, mr.iid)
    ctx.tickets.bindThread(ticketId, { source: SOURCE, id: targetThread(targetId, 'mr', mr.iid) }, own)
    ctx.threads.patch(thread, { targetId, number: mr.iid, isMergeRequest: true, url: mr.web_url, mrAuthor: mr.author.username, title: mr.title })
  })
}
function closeMergeRequest(ctx: SourceContext, mr: GitLabMergeRequest, outcome: 'merged' | 'closed', targetId: string): void {
  if (!ctx.tickets.open().some(ticket => mergeRequestsOf(ticket, true).some(ref => ref.targetId === targetId && ref.iid === mr.iid))) return
  const at = outcome === 'merged' ? mr.merged_at ?? null : mr.closed_at ?? null
  ctx.tickets.threadClosed({ source: SOURCE, id: targetThread(targetId, 'mr', mr.iid) }, outcome, at ?? new Date().toISOString())
}
/** Idempotent terminal notices for non-GitLab channels when a ticket following a merge request ends with it. */
export function mrEndNotices(ticket: Ticket, request: string, gitlabs: readonly GitLabDeployment[]): OutboundMessage[] {
  const outcome = ticket.ended?.outcome
  const follows = (ticket.follows ?? []).filter(item => item.closed && MR_THREAD.test(item.thread))
  const latest = (items: Follow[]) => items.sort((a, b) => b.closed!.at.localeCompare(a.closed!.at))[0]
  const follow = latest(follows.filter(item => item.own)) ?? latest(follows)
  if ((outcome !== 'merged' && outcome !== 'closed') || !follow) return []
  const [, matchTarget, rawNumber] = MR_THREAD.exec(follow.thread)!
  const targetId = matchTarget!
  const number = Number(rawNumber)
  const gitlab = gitlabs.find(target => target.id === targetId)
  if (!gitlab) return []
  const url = gitlabPage(gitlab, 'mr', number)
  const chinese = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request)
  const text = chinese
    ? outcome === 'merged' ? `[MR !${number}](${url}) 已合并。` : `[MR !${number}](${url}) 已关闭，未合并。`
    : outcome === 'merged' ? `[MR !${number}](${url}) has merged.` : `[MR !${number}](${url}) was closed without merging.`
  return ticket.channels.filter(channel => channel.source !== SOURCE).map(channel => ({
    id: key('mr-terminal', targetId, String(number), channel.source, JSON.stringify(channel.address), outcome), channel, text, kind: 'notice', ticketId: ticket.id }))
}
