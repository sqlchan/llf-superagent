/** Plugin configuration and startup verification for repository access and agent CLI identities. */
import { LIMITS } from './limits.ts'
import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import type { Volatile } from '@deepseek-ai/cordis'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import s from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { runAsWorker, sameDirectory, workerBin, workerEnvironment } from './infra/environment.ts'
import { SetupError } from './setup.ts'

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** Default location of the plugin's state, inside the DSH home's state category. */
export const defaultStateDir = (): string => dshPath('state', 'llf-superagent')
/** Plugin configuration of the llf-superagent entry. Volatile fields apply without a restart because llf-superagent reads them on each use; changing `stateDir` remounts the plugin. */
export const Config = s.object({
  stateDir: s.string().default(defaultStateDir()).description('Directory for the database, locks, worker shims, the agent\'s git configuration and, by default, the ticket directories. Absolute path; defaults to the DSH home\'s state/llf-superagent directory.'),
  promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(100000)
    .description('Largest saved prompt configuration, in characters.').volatile(),
  admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10)
    .description('Pages of thread context one assessment may read.').volatile(),
  admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1)
    .default(15000).description('Time limit of one context read during an assessment, in milliseconds.').volatile(),
})
export type DeploymentConfig = ReturnType<typeof Config>
export interface Machine {
  stateDir: string
  promptMaxChars: Volatile<number>
  admissionContextMaxPages: Volatile<number>
  admissionContextTimeoutMs: Volatile<number>
}
const MOVED: Record<string, string> = {
  repository: 'on the GitHub Source', branchPrefix: 'in the prepare command of the Execution settings', github: 'on the GitHub Source',
  feishu: 'on the Feishu Source', author: 'prompt text', repositoryPath: 'in the prepare command of the Execution settings',
  worktreeRoot: 'the ticket directory of the Execution settings', blockedCommands: 'in the Execution settings',
}

/** Read machine settings and reject unknown configuration keys (naming where deprecated keys moved). */
export function machineOf(config: DeploymentConfig): Machine {
  const unknown = Object.keys(config).filter(key => !(key in (Config.dict ?? {})))
  if (unknown.length) throw new Error(`llf-superagent configuration has keys it does not use: ${unknown.map(key => MOVED[key] ? `${key} (now ${MOVED[key]})` : key).join(', ')}; docs/006-deployment.md lists the keys`)
  const { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config
  if (!stateDir || !isAbsolute(stateDir)) throw new Error('llf-superagent stateDir must be an absolute path')
  return { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs }
}

export const GithubAccountsSchema = z.object({
  repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, 'owner/name').default(''),
  cli: z.string().trim().default(''),
})
/** One more GitLab project on the same glab CLI; `id` is the row key the settings form uses. */
export const GitLabProjectEntrySchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and dashes').default(''),
  host: z.string().trim().default(''), project: z.string().trim().default(''), branch: z.string().trim().default(''),
}).strict()
/** Self-hosted GitLab settings; the first project uses host/project/branch, extra projects use `projects`. An empty branch follows the project's default branch. */
export const GitLabAccountsSchema = z.object({
  host: z.string().trim().default(''), project: z.string().trim().default(''), cli: z.string().trim().default(''), branch: z.string().trim().default(''),
  projects: z.array(GitLabProjectEntrySchema).default([]),
})
export const FeishuBotSchema = z.object({ cli: z.string().trim().default('') })
/** Source configuration keys that affect deployment setup and trigger a restart when changed. */
export const SETUP_FIELDS: Readonly<Record<string, readonly string[]>> = {
  github: Object.keys(GithubAccountsSchema.shape), gitlab: Object.keys(GitLabAccountsSchema.shape), feishu: Object.keys(FeishuBotSchema.shape),
}

export interface Deployment extends Machine {
  repository: string
  github: { cli: string; login: string; noreply: string }
  gitlabs?: GitLabDeployment[]
  feishu?: FeishuBot
}
/** Resolved self-hosted GitLab account, project and working branch. `host` is the hostname `glab --hostname` takes; `webUrl` is the browser origin. */
export interface GitLabDeployment {
  /** Stable short key for this instance+project, used in Thread refs, Channel addresses and Trigger metadata. */
  id: string
  cli: string; host: string; webUrl: string; login: string; userId: number
  project: string; projectId: number; branch: string; defaultBranch: string; email: string
  /** GitLab's project-level Jobs/Pipelines feature; without it a pipeline read is 403 and is not a polling failure. */
  jobsEnabled: boolean
}
/** Stable identity of a GitLab project across one host; URL and Thread prefixes carry it so equal IIDs in two projects never collide. */
export const gitlabTargetId = (host: string, project: string): string =>
  createHash('sha1').update(`${host.toLowerCase()}/${project}`).digest('hex').slice(0, 12)
export interface FeishuBot { cli: string; appId: string; brand: 'feishu' | 'lark'; botId: string; name: string }

/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
export function executable(name: string, path: string, exclude?: string): string {
  if ((name.includes('/') || name.includes('\\')) && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`)
  const windows = process.platform === 'win32'
  const extensions = windows && !extname(name) ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  const names = windows ? [name, ...extensions.map(extension => `${name}${extension}`)] : [name]
  const candidates = isAbsolute(name) ? [name]
    : path.split(delimiter).filter(dir => isAbsolute(dir) && !(exclude && sameDirectory(dir, exclude))).flatMap(dir => names.map(candidate => join(dir, candidate)))
  for (const candidate of candidates) {
    try { if (statSync(candidate).isFile()) { if (windows || (accessSync(candidate, constants.X_OK), true)) return candidate } }
    catch { /* Not an executable file here; try the next PATH directory. */ }
  }
  throw new Error(`${name} is not an executable file${isAbsolute(name) ? '' : ' on PATH'}`)
}

export type Probe = (argv: string[], env?: NodeJS.ProcessEnv) => Promise<string>
/** Run startup checks through DSH's subprocess service with the worker's isolated environment. */
export function workerProbe(subprocess: SubprocessRuntime, stateDir: string, cwd: string, signal: AbortSignal): Probe {
  const env = workerEnvironment(stateDir)
  return (argv, extra) => runAsWorker(subprocess, argv, cwd, AbortSignal.any([signal, AbortSignal.timeout(60_000)]), { ...env, ...extra })
}

const GithubUser = z.object({ login: z.string().regex(/^[A-Za-z0-9-]+$/), id: z.number().int().positive() })
const RepositoryAccess = z.object({ name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), push: z.boolean().nullable() })
function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined /* Non-JSON output; the caller surfaces the setup failure. */ }
  const result = schema.safeParse(value)
  return result.success ? result.data : undefined
}
/** Verify the agent's GitHub CLI identity and push access to the configured repository. */
export async function resolveDeployment(machine: Machine, github: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<Deployment> {
  const { stateDir } = machine
  const accounts = GithubAccountsSchema.parse(github ?? {})
  const remote = accounts.repository
  if (!remote) throw new SetupError('repositoryUnset')
  if (!accounts.cli) throw new SetupError('agentCliUnset')
  let cli: string
  try { cli = executable(accounts.cli, path, workerBin(stateDir)) } catch (error) { throw new SetupError('agentCliMissing', { output: reason(error) }) }
  const text = await probe([cli, 'api', 'user']).catch((error: unknown) => { throw new SetupError('agentCliSignedOut', { output: reason(error) }) })
  const agent = parsed(GithubUser, text)
  if (!agent) throw new SetupError('agentCliNoAccount')
  // Use the canonical repository name returned by GitHub so renamed repositories match incoming notifications.
  const access = parsed(RepositoryAccess, await probe([cli, 'api', `repos/${remote}`, '--jq', '{name: .full_name, push: .permissions.push}']).catch((error: unknown) => {
    throw new SetupError('repositoryUnreadable', { account: agent.login, repository: remote, output: reason(error) })
  }))
  if (!access) throw new SetupError('repositoryUnreported', { repository: remote })
  const repository = access.name
  if (access.push !== true) throw new SetupError('repositoryReadOnly', { account: agent.login, repository })
  return { ...machine, repository, github: { cli, login: agent.login, noreply: `${agent.id}+${agent.login}@users.noreply.github.com` } }
}

/** Normalize a configured GitLab instance URL to the browser origin and the hostname `glab` expects. */
export function gitlabHostOf(raw: string): { host: string; webUrl: string } | undefined {
  const text = raw.trim()
  if (!text) return undefined
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`) } catch { return undefined }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) return undefined
  // `glab --hostname` selects a whole instance, not a path below it.
  if (url.pathname !== '/' && url.pathname !== '') return undefined
  return { host: url.host, webUrl: `${url.protocol}//${url.host}` }
}
/** Normalize a GitLab project path, which may contain subgroups such as `group/sub/project`. */
export function gitlabProjectPath(raw: string): string | undefined {
  const path = raw.trim().replace(/^\/+|\/+$/g, '')
  return /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(path) ? path : undefined
}

const GitLabUser = z.looseObject({ id: z.number().int().positive(), username: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  name: z.string().optional(), email: z.string().nullish(), bot: z.boolean().optional(), user_type: z.string().optional() })
const GitLabProject = z.looseObject({ id: z.number().int().positive(), path_with_namespace: z.string(),
  default_branch: z.string().nullish(), web_url: z.string().nullish(), jobs_enabled: z.boolean().optional(),
  permissions: z.looseObject({ project_access: z.looseObject({ access_level: z.number() }).nullish(),
    group_access: z.looseObject({ access_level: z.number() }).nullish() }).nullish() })
const GitLabAccess = 30
/**
 * Verify the agent's GitLab CLI identity, push access to the configured self-hosted project, and that its working branch exists.
 * `glab` must be logged in to this host; the check never reads a token from plugin settings.
 */
export async function resolveGitLab(machine: Machine, gitlab: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<GitLabDeployment> {
  const { stateDir } = machine
  const accounts = GitLabAccountsSchema.parse(gitlab ?? {})
  if (!accounts.host) throw new SetupError('gitlabHostUnset')
  const host = gitlabHostOf(accounts.host)
  if (!host) throw new SetupError('gitlabHostInvalid', { host: accounts.host })
  if (!accounts.project) throw new SetupError('gitlabProjectUnset')
  const projectPath = gitlabProjectPath(accounts.project)
  if (!projectPath) throw new SetupError('gitlabProjectInvalid', { project: accounts.project })
  if (!accounts.cli) throw new SetupError('gitlabCliUnset')
  let cli: string
  try { cli = executable(accounts.cli, path, workerBin(stateDir)) } catch (error) { throw new SetupError('gitlabCliMissing', { output: reason(error) }) }
  // A host with a port is rejected by `glab api --hostname`; GITLAB_HOST selects the instance instead.
  const api = (path: string) => probe([cli, 'api', path], { GITLAB_HOST: host.host })
  const userText = await api('user').catch((error: unknown) => { throw new SetupError('gitlabCliSignedOut', { output: reason(error) }) })
  const user = parsed(GitLabUser, userText)
  if (!user) throw new SetupError('gitlabCliNoAccount')
  const projectText = await api(`projects/${encodeURIComponent(projectPath)}`).catch((error: unknown) => {
    throw new SetupError('gitlabProjectUnreadable', { account: user.username, project: projectPath, output: reason(error) })
  })
  const project = parsed(GitLabProject, projectText)
  if (!project) throw new SetupError('gitlabProjectUnreported', { project: projectPath })
  const canonical = project.path_with_namespace
  const access = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0)
  if (access < GitLabAccess) throw new SetupError('gitlabProjectReadOnly', { account: user.username, project: canonical })
  const defaultBranch = project.default_branch?.trim() ?? ''
  const requested = accounts.branch || defaultBranch
  if (!requested) throw new SetupError('gitlabBranchMissing', { project: canonical })
  const branchText = await api(`projects/${project.id}/repository/branches/${encodeURIComponent(requested)}`).catch((error: unknown) => {
    throw new SetupError('gitlabBranchNotFound', { project: canonical, branch: requested, output: reason(error) })
  })
  const branch = parsed(z.looseObject({ name: z.string() }), branchText)
  if (!branch?.name) throw new SetupError('gitlabBranchNotFound', { project: canonical, branch: requested })
  return { id: gitlabTargetId(host.host, canonical), cli, host: host.host, webUrl: host.webUrl, login: user.username, userId: user.id,
    project: canonical, projectId: project.id, branch: branch.name, defaultBranch,
    jobsEnabled: project.jobs_enabled === true,
    email: user.email?.trim() || `${user.username}@noreply.${host.host.split(':')[0]}` }
}
/** Resolve the primary GitLab project and every extra project, sharing one glab CLI; duplicate instance+project pairs are kept once. */
export async function resolveGitLabs(machine: Machine, gitlab: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<GitLabDeployment[]> {
  const accounts = GitLabAccountsSchema.parse(gitlab ?? {})
  const targets = new Map<string, GitLabDeployment>()
  const primary = await resolveGitLab(machine, { host: accounts.host, project: accounts.project, cli: accounts.cli, branch: accounts.branch }, probe, path)
  targets.set(primary.id, primary)
  for (const extra of accounts.projects) {
    const dep = await resolveGitLab(machine, { host: extra.host, project: extra.project, cli: accounts.cli, branch: extra.branch }, probe, path)
    if (!targets.has(dep.id)) targets.set(dep.id, dep)
  }
  return [...targets.values()]
}

const AuthStatus = z.object({ appId: z.string().regex(/^cli_[A-Za-z0-9]+$/), brand: z.enum(['feishu', 'lark']).default('feishu'), identities: z.object({ bot: z.object({ status: z.string() }) }) })
const BotInfo = z.object({ bot: z.object({ open_id: z.string().regex(/^ou_[A-Za-z0-9]+$/), app_name: z.string().default('') }) })
/**
 * Verify that the configured Feishu CLI is authenticated as a bot and restricted to strict mode `bot`.
 * Workers invoke this CLI as `lark-cli`, so a CLI that also permits a user identity would let workers act as that user.
 */
export async function resolveFeishuBot(machine: Machine, feishu: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<FeishuBot | undefined> {
  const { cli: name } = FeishuBotSchema.parse(feishu ?? {})
  if (!name) return undefined
  const fail = (error: unknown): never => { throw error instanceof SetupError ? error : new SetupError('feishuCliFailed', { output: reason(error) }) }
  let cli = ''
  try { cli = executable(name, path, workerBin(machine.stateDir)) } catch (error) { fail(error) }
  const run = (...args: string[]): Promise<string> => probe([cli, ...args], {
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  }).catch(fail)
  const text = await run('auth', 'status')
  const status = parsed(AuthStatus, text.slice(text.indexOf('{')))
  if (!status) return fail(new SetupError('feishuNoApp'))
  if (status.identities.bot.status !== 'ready') fail(new SetupError('feishuBotNotReady', { app: status.appId, status: status.identities.bot.status }))
  const mode = /strict-mode:\s*(\w+)/.exec(await run('config', 'strict-mode'))?.[1]
  if (mode !== 'bot') fail(new SetupError('feishuUserIdentity', { mode: mode ?? 'unknown' }))
  // `--format json` unwraps only `data`, whereas this endpoint returns the payload under `bot`.
  const info = parsed(BotInfo, (await run('api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'ndjson')).split('\n')[0] ?? '')
  if (!info) return fail(new SetupError('feishuNoBot'))
  return { cli, appId: status.appId, brand: status.brand, botId: info.bot.open_id, name: info.bot.app_name }
}
