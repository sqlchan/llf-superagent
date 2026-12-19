import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { AgentModel, agentEvents, assembleContextFor, modelSelectionProjectionDefinition,
  type Agent, type AgentOptions, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { initializeRoleModel } from '../src/app/role-models.ts'
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); vi.restoreAllMocks() })
async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  // 0.3's SystemPrompt registers its section-admission projection on construction.
  const admitted = { sections: [], complete: false, needsRebuild: false }
  ctx.reflect.provide('sessionProjections', { register: vi.fn(async () => ({ stateOf: () => admitted })) })
  await ctx.plugin(SystemPrompt)
  const resolve = vi.fn(async value => value)
  const flush = vi.fn(async () => {})
  ctx.reflect.provide('llm', { resolveCallConfig: resolve })
  ctx.reflect.provide('sessionPersistence', { flush })
  // A Session-shaped log: the role-model initializer reads appends, the durable model selection, and the latest request header.
  const events: SessionEvent[] = []
  const session = {
    id: SessionId('role-model'),
    append: (type: string, data: unknown) => {
      const event = { type, data, seq: events.length, time: 0 } as unknown as SessionEvent
      events.push(event)
      return event
    },
    snapshotEvents: () => events,
    requestHeader: () => {
      const header = events.findLast(event => event.type === 'request/header')
      return header ? (header.data as { header: unknown }).header : undefined
    },
  } as unknown as Session
  const options: AgentOptions = { provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') }
  // 0.3 keeps the Agent's model choice in a durable selection projection; the loop captures current() before prompt assembly.
  const readState = () => {
    let state = modelSelectionProjectionDefinition.init({} as never, 0 as never)
    for (const event of events) state = modelSelectionProjectionDefinition.apply(state, event)
    return state
  }
  const model = new AgentModel(readState, session, options)
  const agent = { id: session.id, ctx, session, model, options } as unknown as Agent
  // 0.3's agent loop supplies the provider/model prompt variables from the step's captured selection.
  ctx.systemPrompt.variable('provider', context => context.modelSelection?.provider ?? context.agent?.options.provider)
  ctx.systemPrompt.variable('model', context => context.modelSelection?.model ?? context.agent?.options.model)
  // The 0.3 loop fixes the step's selection before assembly and requires agent/request to preserve that route; a retry
  // keeps the captured selection until the next step assembles again.
  let step: Readonly<ModelSelection> | undefined
  const assemble = async () => {
    const selection = model.current()
    if (!selection) throw new Error('The fixture Agent has no provider/model route')
    step = selection
    return await ctx.systemPrompt.assemble({ ...assembleContextFor(agent), modelSelection: selection })
  }
  const request = async () => {
    if (!step) await assemble()
    const selection = step!
    const config = await agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ ...selection }))
    expect(config.provider, 'agent/request must keep the prepared provider').toBe(selection.provider)
    expect(config.model, 'agent/request must keep the prepared model').toBe(selection.model)
    expect(config.reasoningEffort, 'agent/request must keep the prepared reasoning effort').toBe(selection.reasoningEffort)
    return config
  }
  const record = (selection: ModelSelection) => {
    const event = session.append('request/header', { header: { config: selection }, reason: 'initial' })
    ctx.emit('session/event', session, event)
  }
  return { ctx, agent, session, model, resolve, flush, assemble, request, record }
}
it('keeps prompt variables and initial routing on the role model without saving the host default', async () => {
  const { ctx, agent, request, record, flush, assemble } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker-provider', model: 'worker-model' })
  expect((await assemble()).variables).toMatchObject({ provider: 'worker-provider', model: 'worker-model' })
  const selected = await request()
  expect(selected).toEqual({ provider: 'worker-provider', model: 'worker-model' })
  // The role model is recorded on the Agent only; the host's fallback route stays the default for other Sessions.
  expect(agent.options).toEqual({ provider: 'host', model: 'default', reasoningEffort: ReasoningEffortId('high') })
  expect(agent.session.snapshotEvents().some(event => event.type === 'model/selection')).toBe(true)
  expect(flush).toHaveBeenCalledOnce()
  record(selected)
  // A retry of the same assembled step keeps the same model even after the header is persisted.
  expect(await request()).toEqual(selected)
  await assemble()
  expect(await request()).toEqual(selected)
})
it('lets a later explicit selection win without changing the in-flight assembled step', async () => {
  const { ctx, agent, session, assemble, request } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'one' })
  await assemble()
  const manual = { provider: 'manual', model: 'two', reasoningEffort: ReasoningEffortId('low') }
  const event = session.append('model/selection', manual); ctx.emit('session/event', session, event)
  expect(await request()).toEqual({ provider: 'worker', model: 'one' })
  await assemble()
  expect(await request()).toEqual(manual)
})
it.each(['header', 'selection'])('preserves a resumed Session with existing %s', async kind => {
  const { ctx, agent, resolve } = await fixture()
  const existing = { provider: 'existing', model: 'keep' }
  if (kind === 'header') agent.session.append('request/header', { header: { config: existing }, reason: 'initial' })
  else agent.session.append('model/selection', existing)
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'new' })
  expect(resolve).not.toHaveBeenCalled()
})
it('inherits the host when unset and fails unavailable routes before recording a selection', async () => {
  const { ctx, agent, resolve, request, assemble } = await fixture()
  await initializeRoleModel(ctx, agent, null)
  await assemble()
  expect(await request()).toMatchObject({ provider: 'host', model: 'default' })
  resolve.mockRejectedValueOnce(new Error('unknown provider'))
  await expect(initializeRoleModel(ctx, agent, { provider: 'unknown', model: 'x' })).rejects.toThrow('unknown provider')
  expect(agent.session.snapshotEvents().some(event => event.type === 'model/selection')).toBe(false)
})
