/** GitLab merge request binding, lifecycle observation, and terminal notices. */
import { key, liveTicket, type Follow, type OutboundMessage, type Ticket } from '../core/index.ts'
import type { GitLabDeployment } from '../deployment.ts'
import { sameName } from '../infra/text.ts'
import { gitlabGet, projectPath } from './gitlab-api.ts'
import { gitlabPage, mergeRequestThreadKey, MergeRequestSchema, SOURCE, type GitLabMergeRequest } from './gitlab-trigger.ts'
import { ticketBranch } from './github-pull.ts'
import type { SourceContext } from './host.ts'

const MR_THREAD = /^gitlab:mr:(\d+)$/
const deploymentOf = (ctx: Pick<SourceContext, 'deployment'>): GitLabDeployment => {
  const dep = ctx.deployment.gitlab
  if (!dep) throw new Error('The GitLab Source is not configured')
  return dep
}
/** Reads one merge request of the configured project. */
export async function readMergeRequest(commands: SourceContext['commands'], dep: GitLabDeployment, iid: number): Promise<GitLabMergeRequest> {
  return gitlabGet(commands, dep, MergeRequestSchema, projectPath(dep, `/merge_requests/${iid}`))
}
/** Numeric merge request IIDs a ticket follows, optionally only those still open. */
export function mergeRequestsOf(ticket: Pick<Ticket, 'follows'>, open = false): number[] {
  return (ticket.follows ?? []).filter(item => !open || !item.closed).flatMap(item => {
    const match = MR_THREAD.exec(item.thread)
    return match ? [Number(match[1])] : []
  })
}
export const mergeRequestOf = (ticket: Pick<Ticket, 'follows'>): number | undefined =>
  mergeRequestsOf(ticket, true).at(-1) ?? mergeRequestsOf(ticket).at(-1)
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
 * ticket's branch, keeping at most one active ticket per MR. Returns an error message when refused.
 */
export function claimMergeRequest(ctx: SourceContext, ticketId: string, mr: GitLabMergeRequest): string | undefined {
  const dep = deploymentOf(ctx)
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket || !liveTicket(ticket)) return 'Ticket ended because its merge request was closed'
  const source = ctx.triggers.get(ticket.origin.triggerId)
  const started = source?.source === SOURCE && source.meta.target === 'mr' && source.meta.iid === mr.iid
  const opened = agentMergeRequest(mr, dep) && ticketBranch(ticket, mr.source_branch)
  if (!started && !opened) {
    return `Merge request does not belong to this ticket: use the source MR or an MR by ${dep.login} from a branch whose last path segment is DSH_LLF_SUPERAGENT_NAME; omit mr_number when no MR exists`
  }
  const owner = ctx.tickets.open().find(item => mergeRequestsOf(item, true).includes(mr.iid))
  if (owner && owner.id !== ticketId) return 'Merge request already belongs to another active ticket'
  const follow = ticket.follows?.find(item => item.thread === mergeRequestThreadKey(mr.iid))
  if (!mergeRequestEnd(mr) && (!follow || follow.closed || (opened && !follow.own))) bind(ctx, ticketId, mr, opened)
  return undefined
}
/**
 * Reconciles a polled merge request's state with bound or branch-matching tickets and reports a close or merge to the Engine.
 * An open agent MR auto-binds to the single live ticket on its branch unless that ticket already follows another open MR.
 */
export async function observeMergeRequest(ctx: SourceContext, mr: GitLabMergeRequest): Promise<boolean> {
  const dep = deploymentOf(ctx)
  const outcome = mergeRequestEnd(mr)
  if (outcome) closeMergeRequest(ctx, mr, outcome)
  else {
    const candidates = agentMergeRequest(mr, dep) ? ctx.tickets.open().filter(ticket => ticketBranch(ticket, mr.source_branch)) : []
    const ticket = candidates.length === 1 ? candidates[0]! : undefined
    const reopened = ticket?.follows?.some(item => item.thread === mergeRequestThreadKey(mr.iid) && item.closed)
    if (ticket && (reopened || mergeRequestsOf(ticket, true).every(number => number === mr.iid))) claimMergeRequest(ctx, ticket.id, mr)
  }
  return !!outcome
}
function bind(ctx: SourceContext, ticketId: string, mr: GitLabMergeRequest, own: boolean): void {
  ctx.atomic(() => {
    ctx.tickets.bindThread(ticketId, { source: SOURCE, id: `mr:${mr.iid}` }, own)
    ctx.threads.patch(mergeRequestThreadKey(mr.iid), { number: mr.iid, isMergeRequest: true, url: mr.web_url,
      mrAuthor: mr.author.username, title: mr.title })
  })
}
function closeMergeRequest(ctx: SourceContext, mr: GitLabMergeRequest, outcome: 'merged' | 'closed'): void {
  if (!ctx.tickets.open().some(ticket => mergeRequestsOf(ticket, true).includes(mr.iid))) return
  const at = outcome === 'merged' ? mr.merged_at ?? null : mr.closed_at ?? null
  ctx.tickets.threadClosed({ source: SOURCE, id: `mr:${mr.iid}` }, outcome, at ?? new Date().toISOString())
}
/** Idempotent terminal notices for non-GitLab channels when a ticket following a merge request ends with it. */
export function mrEndNotices(ticket: Ticket, request: string, gitlab: GitLabDeployment): OutboundMessage[] {
  const outcome = ticket.ended?.outcome
  const follows = (ticket.follows ?? []).filter(item => item.closed && MR_THREAD.test(item.thread))
  const latest = (items: Follow[]) => items.sort((a, b) => b.closed!.at.localeCompare(a.closed!.at))[0]
  const follow = latest(follows.filter(item => item.own)) ?? latest(follows)
  if ((outcome !== 'merged' && outcome !== 'closed') || !follow) return []
  const number = Number(MR_THREAD.exec(follow.thread)![1])
  const url = gitlabPage(gitlab, 'mr', number)
  const chinese = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request)
  const text = chinese
    ? outcome === 'merged' ? `[MR !${number}](${url}) 已合并。` : `[MR !${number}](${url}) 已关闭，未合并。`
    : outcome === 'merged' ? `[MR !${number}](${url}) has merged.` : `[MR !${number}](${url}) was closed without merging.`
  return ticket.channels.filter(channel => channel.source !== SOURCE).map(channel => ({
    id: key('mr-terminal', String(number), channel.source, JSON.stringify(channel.address), outcome), channel, text, kind: 'notice', ticketId: ticket.id }))
}
