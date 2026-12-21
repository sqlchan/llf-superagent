import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Engine, key, type Assessor, type Executor, type Trigger } from '../src/core/index.ts'
import { Config, gitlabHostOf, gitlabProjectPath, gitlabTargetId, machineOf, resolveGitLab, resolveGitLabs, type Deployment, type GitLabDeployment, type Machine, type Probe } from '../src/deployment.ts'
import { KV } from '../src/kv.ts'
import { SettingsSchema, anyoneAllowed, settingsPolicy } from '../src/policy.ts'
import { Setup } from '../src/app/setup.ts'
import { sendGitLab } from '../src/sources/gitlab-channel.ts'
import { claimMergeRequest, mergeRequestsOf, mrEndNotices, observeMergeRequest } from '../src/sources/gitlab-mr.ts'
import { gitlabThreadContext, pipelineFact } from '../src/sources/gitlab-read.ts'
import { gitlabKind, pollRound } from '../src/sources/gitlab.ts'
import { gitlabChannel, issueTrigger, mergeRequestTrigger, noteKind, notePlace, noteTrigger, pipelineTrigger,
  type GitLabIssue, type GitLabMergeRequest, type GitLabNote } from '../src/sources/gitlab-trigger.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { Store } from '../src/app/store.ts'
import { credentialHelper, workerGitConfig } from '../src/infra/environment.ts'
import { Commands } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import { testDeployment, testMachine } from './fixtures/deployment.ts'

const HOST = 'gitlab.example.com'
const WEB = `https://${HOST}`
const PROJECT = 'group/sub/project'
const BRANCH = 'release_2.6.200_0831'
const TARGET = gitlabTargetId(HOST, PROJECT)
const GL: GitLabDeployment = { id: TARGET, cli: process.execPath, host: HOST, webUrl: WEB, login: 'agent-bot', userId: 7,
  project: PROJECT, projectId: 42, branch: BRANCH, defaultBranch: 'master', email: 'agent-bot@noreply.example.com', jobsEnabled: true }
const HOST2 = 'gitlab.hik.com:8443'
const WEB2 = `https://${HOST2}`
const PROJECT2 = 'sqlchan/test1210'
const BRANCH2 = 'main'
const TARGET2 = gitlabTargetId(HOST2, PROJECT2)
const GL2: GitLabDeployment = { id: TARGET2, cli: process.execPath, host: HOST2, webUrl: WEB2, login: 'sqlchan', userId: 2,
  project: PROJECT2, projectId: 16, branch: BRANCH2, defaultBranch: BRANCH2, email: 'sqlchan@example.com', jobsEnabled: true }
const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function host(overrides: Partial<SourceContextDeps> = {}, config: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gitlab-'))
  dirs.push(dir)
  const store = new Store(join(dir, 'db.sqlite'))
  stores.push(store)
  const settings = SettingsSchema.parse({
    policy: { sources: { gitlab: { allowed: [{ id: 'alice' }] } } }, eval: { mode: 'auto' },
    sources: { gitlab: { enabled: true, config: { host: WEB, project: PROJECT, cli: 'glab', branch: BRANCH, ...config } } },
  })
  store.saveSettings(settings)
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  sources.register(gitlabKind)
  const deployment: Deployment = overrides.deployment ?? testDeployment({ gitlabs: [GL] })
  const assessor: Assessor = { request: vi.fn(async () => {}) }
  const executor: Executor = { start: vi.fn(async () => {}), deliver: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources), assessor, executor,
    outbox: { send: () => {}, status: () => undefined, withdraw: () => {} } })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const receive = vi.fn(async (trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  const parts: SourceContextDeps = { store, engine, outbox: { send: () => {} }, commands, sources, deployment,
    ready: Promise.resolve(), configured: () => true, receive, ...overrides }
  return { ...parts, store, engine, receive, health: board.all, ctx: sourceContextOf(parts, gitlabKind), deployment: parts.deployment }
}

const at = (hour: number): string => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 86_400_000 + hour * 3_600_000).toISOString()
const alice = { id: 2, username: 'alice', name: 'Alice', user_type: 'human' }
const issue = (fields: Partial<GitLabIssue> = {}): GitLabIssue => ({ id: 1001, iid: 5, project_id: 42, title: 'Fix the header',
  description: '@agent-bot please fix the header', state: 'opened', author: alice, created_at: at(1), updated_at: at(1),
  web_url: `${WEB}/${PROJECT}/-/issues/5`, ...fields })
const merge = (fields: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({ id: 2001, iid: 7, project_id: 42, title: 'Fix the header',
  description: 'details', state: 'opened', author: alice, created_at: at(2), updated_at: at(2), web_url: `${WEB}/${PROJECT}/-/merge_requests/7`,
  source_branch: 'feature/header', target_branch: BRANCH, source_project_id: 42, sha: 'abcdef1234567', ...fields })
const note = (fields: Partial<GitLabNote> = {}): GitLabNote => ({ id: 101, body: 'a note', author: alice,
  created_at: at(3), updated_at: at(3), ...fields })
/** Stubs `glab api` routes keyed by path without its query string; unknown discussion and pipeline lists are empty. */
function glab(h: ReturnType<typeof host>, routes: Record<string, unknown | (() => unknown)>): string[][] {
  const calls: string[][] = []
  vi.spyOn(h.commands, 'run').mockImplementation(async (_program, args) => {
    calls.push(args)
    const path = args[1]!
    const route = routes[path.split('?')[0]!]
    const value = typeof route === 'function' ? (route as () => unknown)() : route
    if (value === undefined) {
      if (path.includes('/discussions')) return '[]'
      if (path.includes('/pipelines')) return '[]'
      throw new Error(`unexpected GitLab request: ${path}`)
    }
    if (value instanceof Error) throw value
    return JSON.stringify(value)
  })
  return calls
}

describe('GitLab deployment setup', () => {
  it('normalizes an instance URL and nested project path, and rejects invalid values', () => {
    expect(gitlabHostOf('gitlab.example.com/')).toEqual({ host: HOST, webUrl: WEB })
    expect(gitlabHostOf('https://gitlab.example.com:8443')).toEqual({ host: 'gitlab.example.com:8443', webUrl: 'https://gitlab.example.com:8443' })
    expect(gitlabHostOf('ftp://gitlab.example.com')).toBeUndefined()
    expect(gitlabHostOf('https://user:pass@gitlab.example.com')).toBeUndefined()
    expect(gitlabHostOf('https://gitlab.example.com/subpath')).toBeUndefined()
    expect(gitlabProjectPath('/group/sub/project/')).toBe('group/sub/project')
    expect(gitlabProjectPath('only-one-name')).toBeUndefined()
    expect(gitlabProjectPath('group//project')).toBeUndefined()
  })
  it('probes the glab account, project push access and the requested working branch', async () => {
    const calls: string[][] = []
    const hosts: Array<string | undefined> = []
    const probe: Probe = async (argv, env) => {
      calls.push(argv)
      hosts.push(env?.GITLAB_HOST)
      const path = argv[2]
      if (path === 'user') return JSON.stringify({ id: 7, username: 'agent-bot', email: 'bot@example.com', user_type: 'human' })
      if (path === `projects/${encodeURIComponent(PROJECT)}`) return JSON.stringify({ id: 42, path_with_namespace: PROJECT, default_branch: 'master',
        web_url: `${WEB}/${PROJECT}`, jobs_enabled: true, permissions: { project_access: { access_level: 30 } } })
      if (path === `projects/42/repository/branches/${encodeURIComponent(BRANCH)}`) return JSON.stringify({ name: BRANCH })
      throw new Error(`unexpected probe: ${argv.join(' ')}`)
    }
    const machine: Machine = machineOf(Config({ stateDir: join(tmpdir(), 'gitlab-setup') }))
    const dep = await resolveGitLab(machine, { host: WEB, project: PROJECT, cli: process.execPath, branch: BRANCH }, probe)
    expect(dep).toEqual({ id: TARGET, cli: process.execPath, host: HOST, webUrl: WEB, login: 'agent-bot', userId: 7, project: PROJECT, projectId: 42,
      branch: BRANCH, defaultBranch: 'master', email: 'bot@example.com', jobsEnabled: true })
    expect(calls.map(argv => argv.slice(1))).toEqual([
      ['api', 'user'],
      ['api', `projects/${encodeURIComponent(PROJECT)}`],
      ['api', `projects/42/repository/branches/${encodeURIComponent(BRANCH)}`],
    ])
    expect(hosts).toEqual([HOST, HOST, HOST])
  })
  it('names each missing or refused setting at the GitLab Source', async () => {
    const machine: Machine = machineOf(Config({ stateDir: join(tmpdir(), 'gitlab-setup') }))
    const base = { host: WEB, project: PROJECT, cli: process.execPath, branch: BRANCH }
    const refuses = async (code: string, config: Record<string, unknown>, answer: Record<string, unknown> | Error = {}) =>
      expect(resolveGitLab(machine, { ...base, ...config }, async argv => {
        const path = argv[2]
        if (path === 'user') return answer instanceof Error ? Promise.reject(answer) : JSON.stringify({ id: 7, username: 'agent-bot', ...answer })
        if (path?.startsWith('projects/')) return JSON.stringify({ id: 42, path_with_namespace: PROJECT, default_branch: 'master', permissions: { project_access: { access_level: 30 } } })
        return JSON.stringify({ name: BRANCH })
      })).rejects.toMatchObject({ place: 'gitlab', code })
    await refuses('gitlabHostUnset', { host: '' })
    await refuses('gitlabHostInvalid', { host: 'ftp://wrong' })
    await refuses('gitlabProjectUnset', { project: '' })
    await refuses('gitlabProjectInvalid', { project: 'single' })
    await refuses('gitlabCliUnset', { cli: '' })
    await refuses('gitlabCliMissing', { cli: 'not-a-real-glab-command' })
    await refuses('gitlabCliSignedOut', {}, new Error('not logged in'))
    await expect(resolveGitLab(machine, base, async argv => argv[2] === 'user' ? '{}' : '{}')).rejects.toMatchObject({ place: 'gitlab', code: 'gitlabCliNoAccount' })
    await expect(resolveGitLab(machine, base, async argv => {
      if (argv[2] === 'user') return JSON.stringify({ id: 7, username: 'agent-bot' })
      if (argv[2]?.startsWith('projects/') && argv[2].includes('/repository/')) return JSON.stringify({ name: BRANCH })
      return JSON.stringify({ id: 42, path_with_namespace: PROJECT, default_branch: 'master', permissions: { project_access: { access_level: 20 } } })
    })).rejects.toMatchObject({ place: 'gitlab', code: 'gitlabProjectReadOnly' })
    await expect(resolveGitLab(machine, base, async argv => {
      if (argv[2] === 'user') return JSON.stringify({ id: 7, username: 'agent-bot' })
      if (argv[2]?.includes('/repository/')) throw new Error('404 Branch Not Found')
      return JSON.stringify({ id: 42, path_with_namespace: PROJECT, default_branch: 'master', permissions: { project_access: { access_level: 30 } } })
    })).rejects.toMatchObject({ place: 'gitlab', code: 'gitlabBranchNotFound' })
  })
  it('resolves a GitLab-only deployment, writes its glab shim and git credential helper, and needs no GitHub account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gitlab-setup-'))
    dirs.push(dir)
    const cli = process.execPath
    const answers: Record<string, string> = {
      [`${HOST}|${cli} api user`]: JSON.stringify({ id: 7, username: 'agent-bot' }),
      [`${HOST}|${cli} api projects/${encodeURIComponent(PROJECT)}`]: JSON.stringify({ id: 42, path_with_namespace: PROJECT,
        default_branch: 'master', permissions: { project_access: { access_level: 30 } } }),
      [`${HOST}|${cli} api projects/42/repository/branches/${encodeURIComponent(BRANCH)}`]: JSON.stringify({ name: BRANCH }),
      [`${HOST2}|${cli} api user`]: JSON.stringify({ id: 2, username: 'sqlchan', email: 'sqlchan@example.com' }),
      [`${HOST2}|${cli} api projects/${encodeURIComponent(PROJECT2)}`]: JSON.stringify({ id: 16, path_with_namespace: PROJECT2,
        default_branch: BRANCH2, permissions: { project_access: { access_level: 30 } } }),
      [`${HOST2}|${cli} api projects/16/repository/branches/${BRANCH2}`]: JSON.stringify({ name: BRANCH2 }),
      [`git config -z --show-origin --get-all credential.https://${HOST}.helper`]:
        `file:${workerGitConfig(dir)}\0${credentialHelper(cli)}\0`,
      [`git config -z --show-origin --get-all credential.https://${HOST2}.helper`]:
        `file:${workerGitConfig(dir)}\0${credentialHelper(cli)}\0`,
    }
    const subprocess = { spawn: vi.fn((spec: { argv: readonly string[] }) => {
      const key = spec.argv.join(' ')
      const answer = answers[`${(spec as { env?: NodeJS.ProcessEnv }).env?.GITLAB_HOST ?? ''}|${key}`] ?? answers[key] ?? ''
      const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
      return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: reader(answer), stderr: reader('') } }
    }) }
    const setup = new Setup({ context: { subprocess } as never, machine: testMachine({ stateDir: dir }), lifetime: new AbortController().signal, restart: vi.fn() })
    const settings = SettingsSchema.parse({ sources: { gitlab: { enabled: true,
      config: { host: WEB, project: PROJECT, cli, branch: BRANCH, pollSeconds: 120, observeCi: true,
        projects: [{ id: 'sqlchan-test1210', host: WEB2, project: PROJECT2, branch: '' }] } } } })
    expect(await setup.run(settings)).toBe(true)
    expect(setup.configured()).toBe(true)
    expect(setup.problem).toBeUndefined()
    expect(setup.deployment.github).toEqual({ cli: '', login: '', noreply: '' })
    expect(setup.deployment.repository).toBe('')
    expect(setup.deployment.gitlabs).toMatchObject([
      { id: TARGET, host: HOST, project: PROJECT, projectId: 42, branch: BRANCH, login: 'agent-bot' },
      { id: TARGET2, host: HOST2, project: PROJECT2, projectId: 16, branch: BRANCH2, login: 'sqlchan' },
    ])
    const config = readFileSync(workerGitConfig(dir), 'utf8')
    expect(config).toContain(`[credential "${WEB}"]`)
    expect(config).toContain(`[credential "${WEB2}"]`)
    expect(config).toContain(credentialHelper(cli))
    if (process.platform === 'win32') expect(config).toContain('[http]\n\tsslBackend = schannel')
    expect(existsSync(join(dir, 'worker-bin', process.platform === 'win32' ? 'glab.cmd' : 'glab'))).toBe(true)
    expect(subprocess.spawn.mock.calls.some(([spec]) => (spec as { argv: string[] }).argv.join(' ') === ['git', 'config', '-z', '--show-origin', '--get-all',
      `credential.https://${HOST}.helper`].join(' '))).toBe(true)
    expect(subprocess.spawn.mock.calls.some(([spec]) => (spec as { argv: string[] }).argv.join(' ') === ['git', 'config', '-z', '--show-origin', '--get-all',
      `credential.https://${HOST2}.helper`].join(' '))).toBe(true)
  })
})

describe('GitLab Triggers and context', () => {
  it('accepts a mention from an unlisted account as explicit when the admission table says so', () => {
    const settings = SettingsSchema.parse({ policy: { sources: { gitlab: { allowed: [],
      admission: { comments: { unlistedAddressed: 'explicit' } } } } } })
    expect(anyoneAllowed(settings)).toBe(true)
    expect(anyoneAllowed(SettingsSchema.parse({}))).toBe(false)
    const policy = settingsPolicy(settings, { scope: () => ({ listened: true, observed: false, row: 'comments' }) } as never)
    const trigger = noteTrigger(note({ body: '@agent-bot please fix' }), TARGET, 'issue', 5, 'd1', issue().web_url, 'agent-bot')
    expect(policy.gate(trigger, { subscriptions: [], correlated: [], pending: [] } as never, [])).toMatchObject({ admissible: true, strength: 'explicit' })
  })
  it('normalizes issues, merge requests and notes, addresses only the configured account, and keeps inline positions', () => {
    expect(issueTrigger(issue(), 'agent-bot', TARGET)).toMatchObject({ source: 'gitlab', addressed: 'mention', human: true,
      threads: [{ source: 'gitlab', id: `${TARGET}:issue:5` }], actor: { source: 'gitlab', id: 'alice' }, meta: { kind: 'issue', target: 'issue', targetId: TARGET, iid: 5 },
      channel: { thread: `gitlab:${TARGET}:issue:5`, address: { targetId: TARGET, target: 'issue', iid: '5' } } })
    const mr = mergeRequestTrigger(merge(), 'agent-bot', TARGET)
    expect(mr).toMatchObject({ id: key('gitlab-mr', TARGET, '7'), threads: [{ source: 'gitlab', id: `${TARGET}:mr:7` }],
      meta: { kind: 'mr', target: 'mr', targetId: TARGET, isMergeRequest: true, mrAuthor: 'alice', sourceBranch: 'feature/header', targetBranch: BRANCH } })
    expect(mr).not.toHaveProperty('addressed')
    expect(mr.text).toContain('details')
    const diff = note({ id: 102, body: '@agent-bot please adjust', type: 'DiffNote', position: { new_path: 'src/a.ts', new_line: 4 } })
    expect(noteKind(diff)).toBe('inline')
    expect(notePlace(diff)).toBe('src/a.ts:4')
    expect(noteTrigger(diff, TARGET, 'mr', 7, 'disc-1', mr.url!, 'agent-bot')).toMatchObject({ source: 'gitlab', addressed: 'mention',
      meta: { kind: 'inline', target: 'mr', targetId: TARGET, iid: 7, noteId: 102, discussionId: 'disc-1', path: 'src/a.ts', line: 4 },
      channel: { thread: `gitlab:${TARGET}:mr:7`, address: { targetId: TARGET, target: 'mr', iid: '7', discussionId: 'disc-1', url: `${mr.url}#note_102` } }, text: 'src/a.ts:4\n\n@agent-bot please adjust' })
    const bot = { id: 9, username: 'agent-bot', bot: true }
    expect(issueTrigger(issue({ author: bot }), 'other-bot', TARGET).human).toBe(false)
    expect(noteTrigger(note({ author: { id: 3, username: 'ci_bot', user_type: 'project_bot' } }), TARGET, 'issue', 5, 'd', issue().web_url, 'agent-bot').human).toBe(false)
    expect(gitlabChannel(TARGET, 'issue', 5)).toEqual({ source: 'gitlab', thread: `gitlab:${TARGET}:issue:5`, address: { targetId: TARGET, target: 'issue', iid: '5' } })
    expect(pipelineTrigger(TARGET, BRANCH, 'abc', 1, 'summary', 'url')).toMatchObject({ meta: { ci: true, targetId: TARGET, branch: BRANCH, revision: 1 }, human: false })
    expect(pipelineFact({ status: 'failed' }).problem).toBe(true)
  })
  it('reads a merge request conversation from its description and discussions, marking inline notes and bots', async () => {
    const h = host()
    glab(h, {
      [`projects/42/merge_requests/7`]: merge(),
      [`projects/42/merge_requests/7/discussions`]: [
        { id: 'd1', notes: [{ id: 1, body: 'root note', author: alice, created_at: at(1), updated_at: at(1) }] },
        { id: 'd2', notes: [{ id: 2, body: 'inline body', type: 'DiffNote', position: { new_path: 'a.ts', new_line: 3 }, author: { id: 9, username: 'ci-bot', bot: true },
          created_at: at(2), updated_at: at(2) }] },
      ],
    })
    const trigger = noteTrigger(note({ id: 1, body: 'root note' }), TARGET, 'mr', 7, 'd1', merge().web_url, 'agent-bot')
    const part = await gitlabThreadContext.read(h.commands, trigger, 'thread', undefined, {})
    expect(part.messages.map(message => ({ id: message.id, from: message.from, text: message.text, bot: message.bot, path: message.path, line: message.line }))).toEqual([
      { id: merge().web_url, from: 'alice', text: 'Fix the header\n\ndetails', bot: undefined, path: undefined, line: undefined },
      { id: '1', from: 'alice', text: 'root note', bot: undefined, path: undefined, line: undefined },
      { id: '2', from: 'ci-bot', text: 'a.ts:3\n\ninline body', bot: true, path: 'a.ts', line: 3 },
    ])
    expect(gitlabThreadContext.messageId(trigger)).toBe('1')
  })
})

describe('GitLab polling', () => {
  it('takes in new issues, merge requests and notes once, advances each list cursor, and uses the configured branch for CI', async () => {
    const h = host({}, { observeMergeRequests: true, observeComments: true })
    h.store.set(KV.gitlab.issues(TARGET), { since: at(0) })
    h.store.set(KV.gitlab.mergeRequests(TARGET), { since: at(0) })
    const calls = glab(h, {
      'projects/42/issues': [issue()],
      'projects/42/issues/5/discussions': [{ id: 'd1', notes: [
        { id: 100, body: 'system', author: { id: 1, username: 'ghost' }, system: true, created_at: at(1), updated_at: at(1) },
        note({ id: 101, body: 'another note', created_at: at(3), updated_at: at(3) }),
      ] }],
      'projects/42/merge_requests': [merge()],
      'projects/42/merge_requests/7/discussions': [{ id: 'd2', notes: [note({ id: 102, body: 'nit', type: 'DiffNote',
        position: { new_path: 'src/a.ts', new_line: 3 }, created_at: at(4), updated_at: at(4) })] }],
    })
    await pollRound(h.ctx)
    expect(h.receive.mock.calls.map(([trigger]) => [trigger.meta.target, trigger.meta.kind, trigger.meta.iid, trigger.human]))
      .toEqual([['issue', 'issue', 5, true], ['issue', 'conversation', 5, true], ['mr', 'mr', 7, true], ['mr', 'inline', 7, true]])
    expect(h.health.gitlab!.state).toBe('ready')
    expect(calls.some(args => args[1]?.startsWith('projects/42/issues?') && args.includes('--paginate'))).toBe(true)
    expect(h.store.get(KV.gitlab.issues(TARGET))!.since > at(4)).toBe(true)
    expect(h.store.get(KV.gitlab.mergeRequests(TARGET))!.since > at(4)).toBe(true)
    h.receive.mockClear()
    await pollRound(h.ctx)
    expect(h.receive).not.toHaveBeenCalled()
  })
  it('emits a pipeline Trigger only when failure state changes on the configured working branch, with distinct ids', async () => {
    const h = host({}, { observeCi: true })
    const pipelines = [
      { id: 11, sha: 'abcdef1234567', ref: BRANCH, status: 'failed', web_url: `${WEB}/${PROJECT}/-/pipelines/11` },
      { id: 11, sha: 'abcdef1234567', ref: BRANCH, status: 'failed', web_url: `${WEB}/${PROJECT}/-/pipelines/11` },
      { id: 12, sha: '1234567abcdef', ref: BRANCH, status: 'success', web_url: `${WEB}/${PROJECT}/-/pipelines/12` },
      { id: 13, sha: '7654321abcdef', ref: BRANCH, status: 'failed', web_url: `${WEB}/${PROJECT}/-/pipelines/13` },
    ]
    const calls = glab(h, {
      'projects/42/issues': [], 'projects/42/merge_requests': [], 'projects/42/pipelines': () => { const pipeline = pipelines.shift(); return pipeline ? [pipeline] : [] },
    })
    await pollRound(h.ctx)
    expect(h.receive).not.toHaveBeenCalled()
    await pollRound(h.ctx)
    expect(h.receive).not.toHaveBeenCalled()
    await pollRound(h.ctx)
    expect(h.receive.mock.calls.map(([trigger]) => [trigger.meta.branch, trigger.meta.revision, trigger.meta.sha])).toEqual([[BRANCH, 1, '1234567abcdef']])
    expect(h.receive.mock.calls[0]![0].text).toContain(`CI passed on ${BRANCH}`)
    await pollRound(h.ctx)
    expect(h.receive.mock.calls.map(([trigger]) => [trigger.meta.revision, trigger.meta.sha])).toEqual([[1, '1234567abcdef'], [2, '7654321abcdef']])
    expect(calls.some(args => args[1]?.includes(`ref=${encodeURIComponent(BRANCH)}`))).toBe(true)
  })
  it('skips branch pipeline reads for a project with Jobs/Pipelines disabled instead of failing every poll', async () => {
    const noCi = { ...GL, jobsEnabled: false }
    const h = host({ deployment: testDeployment({ gitlabs: [noCi, GL2] }) }, { observeCi: true })
    const calls = glab(h, {
      'projects/42/issues': [], 'projects/42/merge_requests': [],
      'projects/16/issues': [], 'projects/16/merge_requests': [],
      'projects/16/pipelines': [{ id: 20, sha: 'abcdef1234567', ref: BRANCH2, status: 'success' }],
    })
    await pollRound(h.ctx)
    expect(calls.some(args => args[1]?.startsWith('projects/42/pipelines'))).toBe(false)
    expect(calls.some(args => args[1]?.startsWith('projects/16/pipelines'))).toBe(true)
    expect(h.health.gitlab!.state).toBe('ready')
  })
  it('watches every configured project with distinct Trigger and Thread ids, per-project cursors and environment', async () => {
    const h = host({ deployment: testDeployment({ gitlabs: [GL, GL2] }) },
      { projects: [{ id: 'sqlchan-test1210', host: WEB2, project: PROJECT2, branch: '' }] })
    for (const id of [TARGET, TARGET2]) {
      h.store.set(KV.gitlab.issues(id), { since: at(0) })
      h.store.set(KV.gitlab.mergeRequests(id), { since: at(0) })
    }
    const secondIssue = issue({ id: 1002, iid: 5, project_id: 16, description: '@sqlchan please fix the second project',
      web_url: `${WEB2}/${PROJECT2}/-/issues/5` })
    const calls = glab(h, {
      'projects/42/issues': [issue()], 'projects/42/merge_requests': [],
      'projects/16/issues': [secondIssue], 'projects/16/merge_requests': [],
    })
    await pollRound(h.ctx)
    const triggers = h.receive.mock.calls.map(([trigger]) => trigger)
    expect(triggers.map(trigger => trigger.meta.targetId)).toEqual([TARGET, TARGET2])
    expect(new Set(triggers.map(trigger => trigger.id)).size).toBe(2)
    expect(triggers.map(trigger => trigger.threads[0]!.id)).toEqual([`${TARGET}:issue:5`, `${TARGET2}:issue:5`])
    expect(h.store.get(KV.gitlab.issues(TARGET))!.since > at(4)).toBe(true)
    expect(h.store.get(KV.gitlab.issues(TARGET2))!.since > at(4)).toBe(true)
    expect(calls.some(args => args[1]?.startsWith('projects/16/issues?'))).toBe(true)
    const values = gitlabKind.environment!.values({ deployment: h.deployment, config: h.ctx.config('gitlab') as never, trigger: triggers[1]! })
    expect(values).toMatchObject({ DSH_LLF_SUPERAGENT_GITLAB_URL: WEB2, DSH_LLF_SUPERAGENT_GITLAB_HOST: HOST2,
      DSH_LLF_SUPERAGENT_GITLAB_PROJECT: PROJECT2, DSH_LLF_SUPERAGENT_GITLAB_BRANCH: BRANCH2,
      DSH_LLF_SUPERAGENT_GITLAB_ACCOUNT: 'sqlchan', DSH_LLF_SUPERAGENT_GITLAB_TARGET: TARGET2, DSH_LLF_SUPERAGENT_GITLAB_IID: '5' })
  })
})

describe('GitLab replies and merge request binding', () => {
  it('replies in a diff discussion once, using the embedded marker to keep retries idempotent', async () => {
    const h = host()
    const discussion = { id: 'disc-1', notes: [note({ id: 1, body: 'root' })] }
    const calls = glab(h, {
      [`projects/42/merge_requests/7/discussions`]: () => [discussion],
      [`projects/42/merge_requests/7/discussions/disc-1/notes`]: () => {
        const body = 'reply with marker'
        return undefined
      },
    })
    const message = { id: 'm1', text: 'reply', channel: gitlabChannel(TARGET, 'mr', 7, `${WEB}/${PROJECT}/-/merge_requests/7#note_1`, 'disc-1') }
    // The POST is a raw-field argument rather than a GET; return a valid note after recording it.
    const hosts: Array<Record<string, string | undefined> | undefined> = []
    vi.mocked(h.commands.run).mockImplementation(async (program, args, _cwd, extraEnv) => {
      calls.push(args)
      hosts.push(extraEnv)
      const path = args[1]!
      if (args.includes('POST')) {
        const body = args.find(value => value.startsWith('body='))!.slice(5)
        discussion.notes.push(note({ id: 2, body, author: { id: 7, username: 'agent-bot' } }))
        return JSON.stringify(note({ id: 2, body, author: { id: 7, username: 'agent-bot' } }))
      }
      if (path.startsWith('projects/42/merge_requests/7/discussions')) return JSON.stringify([discussion])
      throw new Error(`unexpected request ${args.join(' ')}`)
    })
    expect(await sendGitLab({ commands: h.commands }, message)).toBe('sent')
    expect(await sendGitLab({ commands: h.commands }, message)).toBe('sent')
    const posts = calls.filter(args => args.includes('POST'))
    expect(posts).toHaveLength(1)
    expect(posts[0]![1]).toBe('projects/42/merge_requests/7/discussions/disc-1/notes')
    expect(posts[0]).not.toContain('--hostname')
    expect(hosts.every(env => env?.GITLAB_HOST === HOST)).toBe(true)
    expect(posts[0]!.find(value => value.startsWith('body='))).toContain('<!-- llf-superagent:m1 -->')
  })
  it('binds an agent-authored merge request on the ticket branch, refuses others, and ends the ticket when it merges', async () => {
    const h = host()
    const request = mergeRequestTrigger(merge({ description: '@agent-bot please fix' }), 'agent-bot', TARGET)
    h.store.triggers.save(request)
    h.store.tickets.save({ id: 't1', title: 'one', decisionId: 'd1', mandate: { strength: 'explicit', policyVersion: '', basis: { via: 'listed' },
      actor: { source: 'gitlab', id: 'alice' }, scope: '' }, channels: [], assignments: [], inputs: [], undelivered: [], createdAt: '', updatedAt: '',
      execution: { name: 'fix-1', directory: '/w/fix-1', assignment: '' }, origin: { triggerId: request.id, triggerIds: [request.id] } })
    const mr = merge({ author: { id: 7, username: 'agent-bot' }, source_branch: 'agent/fix-1' })
    expect(claimMergeRequest(h.ctx, 't1', mr, GL)).toBeUndefined()
    expect(h.store.tickets.get('t1')!.follows).toEqual([{ thread: `gitlab:${TARGET}:mr:7`, own: true }])
    expect(mergeRequestsOf(h.store.tickets.get('t1')!, true)).toEqual([{ targetId: TARGET, iid: 7 }])
    h.store.tickets.save({ ...h.store.tickets.get('t1')!, id: 't2', execution: { name: 'fix-2', directory: '/w/fix-2', assignment: '' },
      follows: undefined, origin: { triggerId: 'missing-trigger', triggerIds: [] } })
    expect(claimMergeRequest(h.ctx, 't2', mr, GL)).toContain('does not belong')
    await observeMergeRequest(h.ctx, { ...mr, state: 'merged', merged_at: at(5), updated_at: at(5) }, GL)
    expect(h.store.tickets.get('t1')!.follows![0]!.closed).toMatchObject({ outcome: 'merged' })
  })
})
