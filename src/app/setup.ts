/** Probes repository and account CLIs, configures the worker execution environment and command shims, and tracks setup readiness. */
import type { Context } from '@deepseek-ai/cordis'
import { UserError } from '../core/index.ts'
import { SETUP_FIELDS, resolveDeployment, resolveFeishuBot, resolveGitLabs, workerProbe, type Deployment, type Machine } from '../deployment.ts'
import { agentVariables, verifyEnvironment, withoutDirectory, workerBin, workerEnvironment as buildWorkerEnvironment, writeEnvironment } from '../infra/environment.ts'
import type { Settings, SettingsBlock } from '../policy.ts'
import { SetupError, type SetupProblem } from '../setup.ts'

export interface SetupHost {
  readonly context: Context
  readonly machine: Machine
  readonly lifetime: AbortSignal
  restart(): void
}

const setupFields = (settings: Settings) =>
  JSON.stringify(Object.entries(SETUP_FIELDS).map(([id, keys]) => keys.map(key => settings.sources[id]?.config[key] ?? '')))
export const setupChanged = (before: Settings, after: Settings): boolean => setupFields(before) !== setupFields(after)
/** Whether any of a Source's deployment fields holds a value; an all-empty Source is not configured. */
const provided = (config: unknown): boolean => !!config && typeof config === 'object'
  && Object.values(config as Record<string, unknown>).some(value => (typeof value === 'string' && value.trim() !== '')
    || (Array.isArray(value) && value.length > 0))

/**
 * Resolves the target repository, GitHub account, and optional Feishu bot by probing CLIs, then writes and applies the isolated git and shim environment used by worker processes.
 * `Runtime` runs it at startup to gate orchestration readiness, while `Settings` uses it to validate account changes, update blocked command shims, and schedule restarts.
 */
export class Setup {
  private resolved?: Deployment
  problem?: SetupProblem
  feishuProblem?: SetupProblem
  /** PATH with the worker shim directory removed so the host's own CLI calls invoke the real binaries. */
  private readonly path: string
  /** Environment variables pointing agent subprocesses at the isolated git config and command shims. */
  private readonly variables: Record<string, string | undefined>
  /** Environment overrides for worker shell tools and subprocesses, available once setup resolves. */
  private workerEnv?: NodeJS.ProcessEnv
  constructor(private readonly host: SetupHost) {
    this.path = withoutDirectory(process.env.PATH ?? '', workerBin(host.machine.stateDir))
    this.variables = agentVariables(host.machine.stateDir)
  }
  /** Host command environment with agent git variables applied and the worker shim directory excluded from PATH. */
  get commandEnvironment(): Record<string, string | undefined> { return { ...this.variables, PATH: this.path } }
  /** Environment that worker shells and setup subprocesses run with, or undefined until setup resolves. */
  get workerEnvironment(): NodeJS.ProcessEnv | undefined { return this.workerEnv }
  get deployment(): Deployment {
    if (!this.resolved) throw new Error(`llf-superagent is waiting for setup: ${this.problem?.detail ?? 'setup has not run'}`)
    return this.resolved
  }
  configured(): boolean { return this.resolved !== undefined }
  /** Resolve deployment accounts and apply the worker environment, recording `SetupError` failures in `problem`/`feishuProblem` and rethrowing unexpected errors. */
  async run(settings: Settings): Promise<boolean> {
    try { this.resolved = await this.resolve(settings); return true }
    catch (error) {
      if (!(error instanceof SetupError)) throw error
      this.problem = error.problem
      return false
    }
  }
  /** Trigger a restart to re-run setup, refusing if setup and Feishu are already healthy so running assignments are not interrupted. */
  check(): void {
    if (this.configured() && !this.feishuProblem) throw new UserError('setupComplete')
    this.restart()
  }
  /** Defer the restart to the next macrotask so the current HTTP or tool caller receives its response first. */
  restart(): void { setTimeout(this.host.restart, 0) }
  /** Verify account CLIs for a modified source block before saving, ignoring setup errors belonging to other blocks. */
  async checkAccounts(block: SettingsBlock, settings: Settings): Promise<void> {
    const { machine } = this.host
    // Clearing a code host's fields switches it off, so there is no account to probe; setup after the restart
    // then either resolves the other host or reports that a code host is still needed.
    if ((block === 'source:github' || block === 'source:gitlab')
      && !provided(settings.sources[block.slice(7)]?.config)) return
    const check = block === 'source:feishu' ? resolveFeishuBot(machine, settings.sources.feishu?.config, this.probe())
      : block === 'source:gitlab' ? resolveGitLabs(machine, settings.sources.gitlab?.config, this.probe())
      : resolveDeployment(machine, settings.sources.github?.config, this.probe())
    await check.catch((error: unknown) => { if (!(error instanceof SetupError) || error.place === block.slice(7)) throw error })
  }
  async blockCommands(blocked: readonly string[]): Promise<void> {
    if (this.resolved) await writeEnvironment(this.resolved, blocked)
  }
  restore(): void { this.workerEnv = undefined }
  /** Probes CLIs the way worker shells run them, using `stateDir` as `cwd` since it exists even before the repository clone is valid. */
  private probe() {
    const { context, machine, lifetime } = this.host
    return workerProbe(context.subprocess, machine.stateDir, machine.stateDir, lifetime)
  }
  private async resolve(settings: Settings): Promise<Deployment> {
    const { context, machine, lifetime } = this.host
    const probe = this.probe()
    // GitHub stays the default code host, and its old errors still lead when neither host is configured.
    // GitLab can be the only host: its fields are enough to replace GitHub, whose empty placeholder then polls nothing.
    const wantsGithub = provided(settings.sources.github?.config), wantsGitlab = provided(settings.sources.gitlab?.config)
    const github = wantsGithub || !wantsGitlab ? await resolveDeployment(machine, settings.sources.github?.config, probe) : undefined
    const gitlabs = wantsGitlab ? await resolveGitLabs(machine, settings.sources.gitlab?.config, probe) : undefined
    const deployment = github ?? { ...machine, repository: '', github: { cli: '', login: '', noreply: '' } }
    const feishu = await resolveFeishuBot(machine, settings.sources.feishu?.config, probe).catch((error: unknown) => {
      if (!(error instanceof SetupError)) throw error
      this.feishuProblem = error.problem
      context.logger.warn('llf-superagent leaves Feishu out: %s', error.message)
      return undefined
    })
    const resolved = { ...deployment, ...(gitlabs?.length ? { gitlabs } : {}), ...(feishu ? { feishu } : {}) }
    const machineProblem = (error: unknown): never => {
      if (error instanceof SetupError) throw error
      throw new SetupError('environmentFailed', { output: error instanceof Error ? error.message : String(error) })
    }
    await writeEnvironment(resolved, settings.executor.blockedCommands).catch(machineProblem)
    this.workerEnv = buildWorkerEnvironment(machine.stateDir)
    await verifyEnvironment(resolved, context.subprocess, lifetime, this.workerEnv).catch((error: unknown) => {
      this.restore()
      machineProblem(error)
    })
    return resolved
  }
}
