/** Thin GitLab REST client over `glab api`, restricted to the configured instance and project. */
import { z } from 'zod'
import type { GitLabDeployment } from '../deployment.ts'
import { validItems, type Commands, type Tally } from '../infra/commands.ts'
import { DiscussionSchema, type GitLabDiscussion, type GitLabTarget } from './gitlab-trigger.ts'

// `glab --hostname` rejects a host with a port; GITLAB_HOST selects the instance for API calls instead.
const args = (method: string, path: string, extra: readonly string[] = []): string[] => ['api', path, '--method', method, ...extra]
const env = (dep: GitLabDeployment): Record<string, string> => ({ GITLAB_HOST: dep.host })
const parse = (raw: string): unknown => raw.trim() ? JSON.parse(raw) as unknown : undefined
/** Paths are built from the numeric project ID resolved at setup; callers never splice user text into the host or project. */
export const projectPath = (dep: GitLabDeployment, suffix: string): string => `projects/${dep.projectId}${suffix}`

/** Reads one GitLab API resource and validates its JSON shape. */
export async function gitlabGet<T>(commands: Commands, dep: GitLabDeployment, schema: z.ZodType<T>, path: string): Promise<T> {
  return schema.parse(parse(await commands.run(dep.cli, args('GET', path), undefined, env(dep))))
}
/** Reads every page of a GitLab API list through `glab api --paginate`, skipping malformed items and counting them in `tally`. */
export async function gitlabPages<T>(commands: Commands, dep: GitLabDeployment, schema: z.ZodType<T>, path: string, tally?: Tally): Promise<T[]> {
  const raw = await commands.run(dep.cli, [...args('GET', path), '--paginate'], undefined, env(dep))
  const value = parse(raw)
  if (!Array.isArray(value)) throw new Error('GitLab returned a non-list response')
  return validItems(schema, value, tally)
}
/** Posts a form-encoded note through `glab api`, returning its validated JSON body. */
export async function gitlabPost<T>(commands: Commands, dep: GitLabDeployment, schema: z.ZodType<T>, path: string, fields: Record<string, string>): Promise<T> {
  const extra = Object.entries(fields).flatMap(([name, value]) => ['--raw-field', `${name}=${value}`])
  return schema.parse(parse(await commands.run(dep.cli, args('POST', path, extra), undefined, env(dep))))
}
/** Reads a complete discussions list for an issue or merge request. */
export async function gitlabDiscussions(commands: Commands, dep: GitLabDeployment, target: GitLabTarget, iid: number, tally?: Tally): Promise<GitLabDiscussion[]> {
  const area = target === 'mr' ? 'merge_requests' : 'issues'
  return gitlabPages(commands, dep, DiscussionSchema, projectPath(dep, `/${area}/${iid}/discussions?per_page=100`), tally)
}
