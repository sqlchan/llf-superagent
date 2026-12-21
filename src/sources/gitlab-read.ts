/** Read-only GitLab repository, conversation, CI pipeline, and merge request inspection for assessments and workers. */
import type { ThreadFact } from '../core/index.ts'
import type { GitLabDeployment } from '../deployment.ts'
import type { Commands, Tally } from '../infra/commands.ts'
import { gitlabDiscussions, gitlabGet, gitlabPages, projectPath } from './gitlab-api.ts'
import { isHumanGitLabUser, IssueSchema, MergeRequestSchema, NoteSchema, noteKind, notePlace, PipelineSchema,
  SOURCE, type GitLabDiscussion, type GitLabIssue, type GitLabMergeRequest, type GitLabNote, type GitLabPipeline, type GitLabTarget } from './gitlab-trigger.ts'
import type { ContextMessage, ThreadContext } from './kind.ts'

const RUNNING = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'])
const FAILED = new Set(['failed'])
const isRunning = (status: string): boolean => RUNNING.has(status)
const isFailed = (status: string): boolean => FAILED.has(status)
/** Thread fact for a branch pipeline: failed first, then unfinished, otherwise its actual state. */
export function pipelineFact(pipeline: Pick<GitLabPipeline, 'status'> | undefined): ThreadFact {
  if (!pipeline) return { label: 'CI', value: { zh: '暂无流水线', en: 'no pipeline' } }
  if (isFailed(pipeline.status)) return { label: { zh: 'CI 失败', en: 'CI failed' }, value: pipeline.status, problem: true }
  if (isRunning(pipeline.status)) return { label: { zh: 'CI 进行中', en: 'CI running' }, value: pipeline.status }
  if (pipeline.status === 'success') return { label: 'CI', value: { zh: '通过', en: 'passed' } }
  return { label: 'CI', value: pipeline.status }
}
/** Human-readable pipeline summary for a CI Trigger, named the way the GitLab UI names pipelines. */
export function pipelineSummary(pipeline: GitLabPipeline, branch: string): string {
  const at = `on ${branch} at ${pipeline.sha.slice(0, 7)}`
  const head = pipeline.status === 'failed' ? `CI failed ${at}: pipeline #${pipeline.id} failed`
    : pipeline.status === 'success' ? `CI passed ${at}: pipeline #${pipeline.id} succeeded`
      : `CI ${pipeline.status} ${at}: pipeline #${pipeline.id}`
  return `${head}\nRead the target project through glab or its gitlab/ resources to inspect the pipeline ${pipeline.id}.`
}
/** Reads the newest pipeline of a branch, if any. */
export async function latestBranchPipeline(commands: Commands, dep: GitLabDeployment, branch: string): Promise<GitLabPipeline | undefined> {
  const listed = await gitlabGet(commands, dep, PipelineSchema.array(), projectPath(dep,
    `/pipelines?ref=${encodeURIComponent(branch)}&per_page=1&order_by=updated_at&sort=desc`))
  return listed[0]
}

function noteMessage(note: GitLabNote, inline: boolean, replyTo?: number): ContextMessage {
  const path = note.position?.new_path ?? note.position?.old_path
  const line = note.position?.new_line ?? note.position?.old_line
  const place = inline ? notePlace(note) : ''
  return { id: String(note.id), from: note.author.username, at: note.created_at ?? note.updated_at ?? '',
    text: [place, note.body ?? ''].filter(Boolean).join('\n\n'), ...!isHumanGitLabUser(note.author) ? { bot: true } : {},
    ...replyTo !== undefined && replyTo !== note.id ? { reply_to: String(replyTo) } : {},
    ...path ? { path, ...line != null ? { line } : {} } : {} }
}
function notesOf(discussions: GitLabDiscussion[], inline: boolean): ContextMessage[] {
  return discussions.flatMap(discussion => {
    const usable = discussion.notes.flatMap(value => { const parsed = NoteSchema.safeParse(value); return parsed.success && !parsed.data.system ? [parsed.data] : [] })
    return usable.map((note, index) => ({ note, replyTo: index ? usable[0]?.id : undefined }))
  }).sort((a, b) => (a.note.created_at ?? '').localeCompare(b.note.created_at ?? ''))
    .map(({ note, replyTo }) => noteMessage(note, inline, replyTo))
}
function describeIssue(issue: GitLabIssue): ContextMessage {
  return { id: issue.web_url, from: issue.author.username, at: issue.created_at, text: `${issue.title}\n\n${issue.description ?? ''}`,
    ...!isHumanGitLabUser(issue.author) ? { bot: true } : {}, url: issue.web_url }
}
function describeMergeRequest(mr: GitLabMergeRequest): ContextMessage {
  return { id: mr.web_url, from: mr.author.username, at: mr.created_at, text: `${mr.title}\n\n${mr.description ?? ''}`,
    ...!isHumanGitLabUser(mr.author) ? { bot: true } : {}, url: mr.web_url }
}

/**
 * Context reader for a GitLab Trigger: an inline diff discussion, the issue or merge request description followed by
 * all conversations, or the single message a pipeline Trigger carries.
 */
export const gitlabThreadContext: ThreadContext<unknown> = {
  messageId: trigger => trigger.meta.noteId != null ? String(trigger.meta.noteId) : trigger.url ?? '',
  read: async (commands, trigger, part, _cursor) => {
    if (typeof trigger.meta.branch === 'string') {
      const message = { id: trigger.url ?? trigger.id, from: 'CI', at: trigger.at, text: trigger.text, bot: true as const }
      return { messages: [message], body: { status: 'branch_ci', messages: [message] }, status: 'branch_ci' }
    }
    const dep = commands.deployment.gitlabs?.find(target => target.id === trigger.meta.targetId)
      ?? (commands.deployment.gitlabs?.length === 1 ? commands.deployment.gitlabs[0] : undefined)
    if (!dep) throw new Error('The GitLab Source has no configured account')
    const target: GitLabTarget = trigger.meta.target === 'mr' ? 'mr' : 'issue'
    const iid = Number(trigger.meta.iid)
    const inline = trigger.meta.kind === 'inline' && typeof trigger.meta.discussionId === 'string'
    if (inline) {
      const discussions = await gitlabDiscussions(commands, dep, target, iid)
      const discussion = discussions.find(item => item.id === trigger.meta.discussionId)
      const messages = discussion ? notesOf([discussion], true) : []
      const read = part === 'thread' ? messages : messages.slice(0, 1)
      return { messages: read, body: { status: 'review_thread', messages: read }, status: 'review_thread' }
    }
    const discussions = await gitlabDiscussions(commands, dep, target, iid)
    const description = target === 'mr'
      ? describeMergeRequest(await gitlabGet(commands, dep, MergeRequestSchema, projectPath(dep, `/merge_requests/${iid}`)))
      : describeIssue(await gitlabGet(commands, dep, IssueSchema, projectPath(dep, `/issues/${iid}`)))
    // Merge request diff notes are inline notes; include their file and line in the model-facing text.
    const messages = [description, ...notesOf(discussions, target === 'mr')]
    return { messages, body: { messages } }
  },
}

const PAGE = 20
function pageOf(resource: string, messages: ContextMessage[], page: number) {
  const start = (page - 1) * PAGE
  const slice = messages.slice(start, start + PAGE)
  return { messages: slice, ...start + PAGE < messages.length ? { next_resource: `${resource}/${page + 1}` } : {} }
}
/** Reads a GitLab issue, merge request, their notes by page, or one inline discussion as model-facing messages. */
export async function readGitLab(commands: Commands, resource: string): Promise<unknown> {
  const header = /^gitlab\/([0-9a-f]{12})\/(issues|merge_requests)\/([1-9]\d*)(?:\/(notes)\/([1-9]\d*)|(\/discussions)\/([^/]+))?$/.exec(resource)
  if (!header) throw new Error('Use gitlab/<target>/issues/<iid> or gitlab/<target>/merge_requests/<iid>, or append /notes/<page> or /discussions/<id>; the target is DSH_LLF_SUPERAGENT_GITLAB_TARGET')
  const [, targetId, area, rawIid, , rawPage, , rawDiscussion] = header
  const target: GitLabTarget = area === 'merge_requests' ? 'mr' : 'issue'
  const iid = Number(rawIid)
  const config = commands.deployment.gitlabs?.find(target => target.id === targetId)
  if (!config) throw new Error('The GitLab Source has no configured account')
  const tally: Tally = { skipped: 0 }
  if (rawDiscussion !== undefined) {
    const discussions = await gitlabDiscussions(commands, config, target, iid, tally)
    const discussion = discussions.find(item => item.id === decodeURIComponent(rawDiscussion))
    if (!discussion) throw new Error('No GitLab discussion has that id')
    const inline = discussion.notes.some(note => { const parsed = NoteSchema.safeParse(note); return parsed.success && noteKind(parsed.data) === 'inline' })
    return { messages: notesOf([discussion], inline) }
  }
  const discussions = await gitlabDiscussions(commands, config, target, iid, tally)
  const inline = target === 'mr'
  const allNotes = notesOf(discussions, inline)
  if (rawPage !== undefined) return { ...pageOf(`gitlab/${targetId}/${area}/${iid}/notes`, allNotes, Number(rawPage)), ...tally.skipped ? { skipped: tally.skipped } : {} }
  if (target === 'mr') {
    const mr = await gitlabGet(commands, config, MergeRequestSchema, projectPath(config, `/merge_requests/${iid}`))
    return { iid: mr.iid, number: mr.iid, title: mr.title, state: mr.state, source_branch: mr.source_branch, target_branch: mr.target_branch,
      ...(mr.merged_at ? { merged: true } : {}), ...describeMergeRequest(mr) }
  }
  const issue = await gitlabGet(commands, config, IssueSchema, projectPath(config, `/issues/${iid}`))
  return { iid: issue.iid, number: issue.iid, title: issue.title, state: issue.state, ...describeIssue(issue) }
}
