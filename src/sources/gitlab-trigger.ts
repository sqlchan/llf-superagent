/** Normalizes self-hosted GitLab issues, merge requests, discussions, notes and pipelines into domain Triggers. */
import { z } from 'zod'
import { key, type ChannelRef, type Trigger } from '../core/index.ts'
import { gitlabTargetId, type GitLabDeployment } from '../deployment.ts'
import { escapeRegExp, sameName } from '../infra/text.ts'

export const SOURCE = 'gitlab'
export type GitLabTarget = 'issue' | 'mr'
export const targetThread = (targetId: string, target: GitLabTarget, iid: number): string => `${targetId}:${target}:${iid}`
export const targetThreadKey = (targetId: string, target: GitLabTarget, iid: number): string => `${SOURCE}:${targetId}:${target}:${iid}`
export const mergeRequestThreadKey = (targetId: string, iid: number): string => `${SOURCE}:${targetId}:mr:${iid}`
export const ciThreadKey = (targetId: string, branch: string): string => `${SOURCE}:${targetId}:ci:${branch}`
export const gitlabPage = (deployment: Pick<GitLabDeployment, 'webUrl' | 'project'>, target: GitLabTarget, iid: number): string =>
  `${deployment.webUrl}/${deployment.project}/-/${target === 'mr' ? 'merge_requests' : 'issues'}/${iid}`
/** GitLab reply address: an issue or merge request conversation, or the discussion an inline note belongs to. */
export const gitlabChannel = (targetId: string, target: GitLabTarget, iid: number, url?: string, discussionId?: string): ChannelRef => ({
  source: SOURCE, thread: targetThreadKey(targetId, target, iid),
  address: { targetId, target, iid: String(iid), ...(discussionId ? { discussionId } : {}), ...(url ? { url } : {}) },
})

/** A GitLab user; bot and service accounts are never treated as people. */
export const GitLabUserSchema = z.looseObject({
  id: z.number().optional(), username: z.string(), name: z.string().nullish(),
  bot: z.boolean().optional(), user_type: z.string().nullish(),
})
export type GitLabUser = z.infer<typeof GitLabUserSchema>
export const isHumanGitLabUser = (user: GitLabUser): boolean =>
  !user.bot && (!user.user_type || user.user_type === 'human' || user.user_type === 'User')

export const NotePositionSchema = z.looseObject({
  position_type: z.string().nullish(), new_path: z.string().nullish(), old_path: z.string().nullish(),
  new_line: z.number().nullish(), old_line: z.number().nullish(),
})
/** A note returned by GitLab's discussions API; merge request diff notes carry a `DiffNote` type and position. */
export const NoteSchema = z.looseObject({
  id: z.number().int(), body: z.string().nullish(), author: GitLabUserSchema,
  created_at: z.string().nullish(), updated_at: z.string().nullish(), system: z.boolean().optional(),
  type: z.string().nullish(), position: NotePositionSchema.nullish(), resolvable: z.boolean().nullish(), resolved: z.boolean().nullish(),
})
export type GitLabNote = z.infer<typeof NoteSchema>
export const DiscussionSchema = z.looseObject({ id: z.string(), individual_note: z.boolean().optional(), notes: z.array(z.unknown()) })
export type GitLabDiscussion = z.infer<typeof DiscussionSchema>
export const IssueSchema = z.looseObject({
  id: z.number(), iid: z.number().int(), project_id: z.number().optional(), title: z.string(), description: z.string().nullish(),
  state: z.string(), author: GitLabUserSchema, created_at: z.string(), updated_at: z.string(), web_url: z.string(),
  confidential: z.boolean().optional(),
})
export type GitLabIssue = z.infer<typeof IssueSchema>
export const PipelineSchema = z.looseObject({
  id: z.number().int(), sha: z.string(), ref: z.string(), status: z.string(),
  web_url: z.string().nullish(), created_at: z.string().nullish(), updated_at: z.string().nullish(),
})
export type GitLabPipeline = z.infer<typeof PipelineSchema>
export const MergeRequestSchema = z.looseObject({
  id: z.number(), iid: z.number().int(), project_id: z.number().optional(), title: z.string(), description: z.string().nullish(),
  state: z.string(), author: GitLabUserSchema, created_at: z.string(), updated_at: z.string(), web_url: z.string(),
  source_branch: z.string(), target_branch: z.string().optional(), source_project_id: z.number().optional(),
  sha: z.string().nullish(), merged_at: z.string().nullish(), closed_at: z.string().nullish(), head_pipeline: PipelineSchema.nullish(),
})
export type GitLabMergeRequest = z.infer<typeof MergeRequestSchema>

export const mentions = (text: string, username: string): boolean =>
  new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(username)}(?![a-zA-Z0-9_-])`, 'i').test(text)
const author = (user: GitLabUser, agent: string) =>
  ({ actor: { source: SOURCE, id: user.username }, human: isHumanGitLabUser(user) && !sameName(user.username, agent) })

export function issueTrigger(issue: GitLabIssue, agent: string, targetId: string): Trigger {
  const body = issue.description ?? ''
  return { id: key('gitlab-issue', targetId, String(issue.iid)), source: SOURCE,
    threads: [{ source: SOURCE, id: targetThread(targetId, 'issue', issue.iid) }], ...author(issue.author, agent), at: issue.created_at,
    text: `${issue.title}\n\n${body}`, ...(mentions(body, agent) ? { addressed: 'mention' as const } : {}),
    channel: gitlabChannel(targetId, 'issue', issue.iid, issue.web_url), url: issue.web_url,
    meta: { kind: 'issue', target: 'issue', targetId, iid: issue.iid, issueAuthor: issue.author.username } }
}
export function mergeRequestTrigger(mr: GitLabMergeRequest, agent: string, targetId: string): Trigger {
  const body = mr.description ?? ''
  return { id: key('gitlab-mr', targetId, String(mr.iid)), source: SOURCE,
    threads: [{ source: SOURCE, id: targetThread(targetId, 'mr', mr.iid) }], ...author(mr.author, agent), at: mr.created_at,
    text: `${mr.title}\n\n${body}`, ...(mentions(body, agent) ? { addressed: 'mention' as const } : {}),
    channel: gitlabChannel(targetId, 'mr', mr.iid, mr.web_url), url: mr.web_url,
    meta: { kind: 'mr', target: 'mr', targetId, iid: mr.iid, isMergeRequest: true, mrAuthor: mr.author.username,
      sourceBranch: mr.source_branch, ...(mr.target_branch ? { targetBranch: mr.target_branch } : {}) } }
}

/** Formats the file and line of a merge request diff note, which GitLab gives as a position instead of a diff hunk. */
export function notePlace(note: Pick<GitLabNote, 'position'>): string {
  const position = note.position
  if (!position) return ''
  const path = position.new_path ?? position.old_path ?? ''
  const line = position.new_line ?? position.old_line
  return path ? `${path}${line != null ? `:${line}` : ''}` : ''
}
export function noteKind(note: Pick<GitLabNote, 'type' | 'position'>): 'inline' | 'conversation' {
  return note.type === 'DiffNote' || note.position ? 'inline' : 'conversation'
}
/** Builds a Trigger for one non-system note of an issue or merge request discussion. */
export function noteTrigger(note: GitLabNote, targetId: string, target: GitLabTarget, iid: number, discussionId: string, webUrl: string,
  agent: string, replyTo?: number): Trigger {
  const kind = noteKind(note)
  const place = kind === 'inline' ? notePlace(note) : ''
  const updated = note.updated_at ?? note.created_at ?? new Date().toISOString()
  const url = `${webUrl}#note_${note.id}`
  return { id: key('gitlab-note', targetId, target, String(iid), String(note.id), updated), source: SOURCE,
    threads: [{ source: SOURCE, id: targetThread(targetId, target, iid) }], ...author(note.author, agent), at: updated,
    text: [place, note.body ?? ''].filter(Boolean).join('\n\n'),
    ...(mentions(note.body ?? '', agent) ? { addressed: 'mention' as const } : {}),
    channel: gitlabChannel(targetId, target, iid, url, discussionId), url,
    meta: { kind, target, targetId, iid, noteId: note.id, discussionId, ...(replyTo ? { inReplyTo: replyTo } : {}),
      ...(kind === 'inline' ? { path: note.position?.new_path ?? note.position?.old_path ?? '',
        line: note.position?.new_line ?? note.position?.old_line ?? null } : {}) } }
}
/** Builds a Trigger for a pipeline transition on the configured working branch; it has no conversation to reply to. */
export function pipelineTrigger(targetId: string, branch: string, sha: string, revision: number, summary: string, url: string): Trigger {
  return { id: key('gitlab-ci', targetId, `branch:${branch}`, String(revision)), source: SOURCE,
    threads: [{ source: SOURCE, id: `${targetId}:ci:${branch}` }], actor: { source: SOURCE, id: '' }, human: false, at: new Date().toISOString(),
    text: summary, url, meta: { ci: true, targetId, branch, sha, revision } }
}

/** Recognizes a GitLab issue or merge request URL (optionally with a note anchor) and maps it to its Thread keys. */
export function gitlabLinks(query: string): string[] {
  const keys: string[] = []
  const direct = /^gitlab:([0-9a-f]{12}):(issue|mr):(\d+)$/.exec(query.trim())
  if (direct) keys.push(`${SOURCE}:${direct[1]}:${direct[2]}:${direct[3]}`)
  const url = /^https?:\/\/([^/\s]+)\/(.+?)\/-\/(issues|merge_requests)\/(\d+)(?:[/?#].*)?$/i.exec(query.trim())
  if (url) {
    const type = url[3]!.toLowerCase() === 'issues' ? 'issue' : 'mr'
    keys.push(`${SOURCE}:${gitlabTargetId(url[1]!, decodeURIComponent(url[2]!))}:${type}:${url[4]}`)
  }
  return keys
}
