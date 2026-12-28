/** GitLab outbound channel: posts issue and merge request notes, including replies to inline diff discussions. */
import { CliError } from '../infra/commands.ts'
import { sameName } from '../infra/text.ts'
import { gitlabDiscussions, gitlabPost, projectPath } from './gitlab-api.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import { gitlabPage, NoteSchema, type GitLabTarget } from './gitlab-trigger.ts'

const ReplySchema = NoteSchema
const statusOf = (error: unknown): number | undefined => error instanceof CliError
  ? (error.code ?? (Number(/\b(404|410)\b/.exec(error.message)?.[1]) || undefined)) : undefined
const missing = (error: unknown): boolean => { const code = statusOf(error); return code === 404 || code === 410 }
/**
 * Posts a note with an embedded HTML marker so retries do not duplicate it. An inline note replies in its discussion;
 * if that discussion is gone the reply falls back to a top-level note on the merge request.
 */
export async function sendGitLab(host: Pick<SourceContext, 'commands'>, message: { id: string; text: string; channel: { address: Record<string, string> } }): Promise<'sent' | 'gone'> {
  const { commands } = host
  const address = message.channel.address
  const targets = commands.deployment.gitlabs ?? []
  const gitlab = targets.find(target => target.id === address.targetId) ?? (targets.length === 1 ? targets[0] : undefined)
  if (!gitlab) throw new Error('The GitLab Source has no configured account for this reply target')
  const target = address.target as GitLabTarget
  const iid = Number(address.iid)
  if ((target !== 'issue' && target !== 'mr') || !Number.isInteger(iid) || iid <= 0) throw new Error('Missing GitLab reply target')
  const marker = `<!-- llf-superagent:${message.id} -->`
  const body = `${message.text}\n\n${marker}`
  const area = target === 'mr' ? 'merge_requests' : 'issues'
  try {
    const discussions = await gitlabDiscussions(commands, gitlab, target, iid)
    const mine = (text: string | null | undefined, username: string): boolean =>
      sameName(username, gitlab.login) && (text ?? '').includes(marker)
    let discussionId = address.discussionId
    if (discussionId) {
      const discussion = discussions.find(item => item.id === discussionId)
      if (discussion) {
        if (discussion.notes.some(note => { const parsed = NoteSchema.safeParse(note); return parsed.success && mine(parsed.data.body, parsed.data.author.username) })) return 'sent'
        const reply = await gitlabPost(commands, gitlab, ReplySchema, projectPath(gitlab, `/${area}/${iid}/discussions/${encodeURIComponent(discussionId)}/notes`), { body })
          .catch((error: unknown) => { if (missing(error)) return undefined; throw error })
        if (reply) return 'sent'
      }
      discussionId = undefined
    }
    // A top-level note is its own discussion. The marker keeps retries idempotent.
    const all = discussions.flatMap(item => item.notes).flatMap(note => { const parsed = NoteSchema.safeParse(note); return parsed.success ? [parsed.data] : [] })
    if (all.some(note => mine(note.body, note.author.username))) return 'sent'
    await gitlabPost(commands, gitlab, ReplySchema, projectPath(gitlab, `/${area}/${iid}/notes`), { body })
    return 'sent'
  } catch (error) {
    if (missing(error)) return 'gone'
    throw error
  }
}
export function gitlabLink(address: Record<string, string>, links: ChannelLinks): ChannelLink {
  const iid = address.iid ?? ''
  const target = address.target === 'mr' ? 'mr' : 'issue'
  const project = links.gitlabs?.find(item => item.id === address.targetId) ?? (links.gitlabs?.length === 1 ? links.gitlabs[0] : undefined)
  const url = address.url ?? (project ? gitlabPage(project, target, Number(iid)) : '')
  return { url, label: target === 'mr' ? { zh: `GitLab 合并请求 !${iid}`, en: `GitLab merge request !${iid}` }
    : { zh: `GitLab Issue #${iid}`, en: `GitLab issue #${iid}` } }
}
