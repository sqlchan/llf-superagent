/** Scoped process environment for managed worker shell tools, without changing the host's ambient environment outside a tool call. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'

/** Shell tools whose child processes inherit the worker's CLI shims and isolated git configuration. */
const SHELL_TOOLS = new Set(['bash', 'pwsh'])

/**
 * Installs a serialized around-dispatch hook for shell tools. While a managed worker's shell call runs, `process.env`
 * carries the worker environment; other shell calls wait their turn and run with the original host environment restored.
 * The child process is started during the wrapped dispatch, so its inherited environment is fixed before the hook returns.
 */
export function installWorkerShellEnvironment(ctx: Context, options: {
  environment(): NodeJS.ProcessEnv | undefined
  managed(agent: Agent | undefined): boolean
}): () => void {
  let tail: Promise<void> = Promise.resolve()
  const serialize = async <T>(task: () => Promise<T>): Promise<T> => {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>(resolve => { release = resolve })
    await previous.catch(() => { /* An earlier failed tool call does not poison the queue. */ })
    try { return await task() } finally { release() }
  }
  return ctx.on('tools/execute', (exec, next) => {
    if (!SHELL_TOOLS.has(exec.name)) return next()
    return serialize(async () => {
      if (!options.managed(exec.agent)) return next()
      const worker = options.environment()
      if (!worker) return next()
      const previous = new Map<string, string | undefined>()
      for (const [name, value] of Object.entries(worker)) {
        previous.set(name, process.env[name])
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      try { return await next() } finally {
        for (const [name, value] of previous) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }
    })
  })
}
