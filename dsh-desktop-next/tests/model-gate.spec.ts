import { afterEach, expect, it, vi } from 'vitest'
import { MODEL_CREDENTIAL, MODEL_VERIFY_ENDPOINT, MODELS_SETTINGS_NS, deriveKeyRef, remoteFailure, readDiscoveredModels } from '../src/client/model-gate.ts'
import { MODEL_PROBE_ROUTE, probeEndpointFor } from '../src/model-probe.ts'
import { registerDesktopOnboarding } from '../src/client/onboarding.tsx'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], setters: [] as ReturnType<typeof vi.fn>[], effects: [] as (() => unknown)[], layoutEffects: [] as (() => unknown)[] }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: () => {
    const setter = vi.fn()
    hooks.setters.push(setter)
    return [hooks.values.shift(), setter]
  },
  useEffect: (effect: () => unknown) => { hooks.effects.push(effect) },
  useLayoutEffect: (effect: () => unknown) => { hooks.layoutEffects.push(effect) },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button', Toast: 'official-toast' }))
afterEach(() => { vi.unstubAllGlobals() })

/** Find a rendered `<button>` by its variant in the onboarding tree. */
function buttonByVariant(node: any, variant: string): any {
  if (!node || typeof node !== 'object') return undefined
  if (node.type === 'button' && node.props?.variant === variant) return node
  const children = node.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = buttonByVariant(child, variant)
      if (found) return found
    }
  } else if (children && typeof children === 'object') {
    return buttonByVariant(children, variant)
  }
  return undefined
}

/** Find a rendered `<input>` by its placeholder in the onboarding tree. */
function inputByPlaceholder(node: any, placeholder: string): any {
  if (!node || typeof node !== 'object') return undefined
  if (node.type === 'input' && node.props?.placeholder === placeholder) return node
  const children = node.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = inputByPlaceholder(child, placeholder)
      if (found) return found
    }
  } else if (children && typeof children === 'object') {
    return inputByPlaceholder(children, placeholder)
  }
  return undefined
}

const keyRef = deriveKeyRef('acme-gateway')

/** Render the gate with a pre-filled custom-provider form and configurable fixtures. */
function fixture(options: {
  storedProviders?: Record<string, { apiKeyEnv?: string }>
  settingsRevision?: number
  mutateOk?: boolean
  setOk?: boolean
  describeConfigured?: boolean
  describeOk?: boolean
  discoverOk?: boolean
  discovered?: string[]
  discoverMessage?: string
  noDiscovery?: boolean
  failDismiss?: boolean
  modelDraft?: string
  probeOk?: boolean
  probeMessage?: string
} = {}) {
  const {
    storedProviders,
    settingsRevision = 4,
    mutateOk = true,
    setOk = true,
    describeConfigured = true,
    describeOk = true,
    discoverOk = true,
    discovered = ['deepseek-chat'],
    discoverMessage = 'discovery refused',
    noDiscovery = false,
    failDismiss = false,
    modelDraft = 'deepseek-chat',
    probeOk = true,
    probeMessage = 'model not found',
  } = options
  const snapshot = { profile: 'desktop', required: false, accountPending: true, edition: 'next', restartPending: false, input: { platform: 'darwin' } }
  // useState order in DesktopOnboarding: snapshot, error, revision, busy, routeDraft,
  // displayNameDraft, baseURLDraft, modelDraft, availableModels, probeStatus, probeMessage,
  // apiKey, verification.
  hooks.values = [snapshot, '', 0, false, 'acme-gateway', '', 'https://gateway.example/v1', modelDraft, [], 'idle', '', 'sk-test-key', '']
  hooks.setters = []; hooks.effects = []; hooks.layoutEffects = []
  const credentials = {
    set: vi.fn(async () => setOk ? { ok: true } : { ok: false, error: 'set refused' }),
    describe: vi.fn(async () => describeOk
      ? { ok: true, value: describeConfigured ? { [keyRef]: { configured: true } } : {} }
      : { ok: false, error: 'describe refused' }),
    unset: vi.fn(async () => ({ ok: true })),
  }
  const settings = {
    describe: vi.fn(async () => ({
      ok: true,
      value: { namespaces: [{ ns: MODELS_SETTINGS_NS, value: { providers: storedProviders ?? {} }, revision: settingsRevision }] },
    })),
    mutate: vi.fn(async () => mutateOk ? { ok: true } : { ok: false, error: 'mutate refused' }),
  }
  const discoverModels = vi.fn(async () => discoverOk
    ? { ok: true, value: discovered.map(id => ({ id })) }
    : { ok: false, error: discoverMessage })
  const bridge = {
    read: vi.fn(async () => snapshot),
    dismissAccount: vi.fn(async () => { if (failDismiss) throw new Error('dismiss failed') }),
    applyPending: vi.fn(async () => {}),
  }
  vi.stubGlobal('window', { dshDesktopSetup: bridge })
  const probeFetch = vi.fn(async () => probeOk
    ? new Response(JSON.stringify({ ok: true }), { status: 200 })
    : new Response(JSON.stringify({ ok: false, error: probeMessage }), { status: 200 }))
  vi.stubGlobal('fetch', probeFetch)
  let Component: (props: any) => any = () => null
  const ctx = {
    remote: { credentials, settings, ...(noDiscovery ? {} : { llm: { discoverModels } }) },
    slots: {
      inject: (_name: string, callback: () => void) => callback(),
      register: (_options: unknown, component: typeof Component) => { Component = component },
    },
    locale: { getLocale: () => ({ active: 'zh-CN' }) },
  }
  registerDesktopOnboarding(ctx as any)
  const tree = Component({
    bridge, zh: true, ctx, accountStatus: 'signed-out', openLogin: vi.fn(), renderNext: vi.fn(),
    renderLoading: vi.fn(() => 'Loading'), renderSurface: (value: unknown) => value,
  })
  const submit = buttonByVariant(tree, 'primary')
  const fetch = buttonByVariant(tree, 'outline')
  const modelInput = inputByPlaceholder(tree, 'deepseek-chat')
  if (!submit) throw new Error('primary (submit) button not found')
  if (!fetch) throw new Error('outline (fetch models) button not found')
  return { credentials, settings, discoverModels, probeFetch, bridge, click: () => submit.props.onClick(), clickFetch: () => fetch.props.onClick(), blurModel: () => modelInput?.props.onBlur?.() }
}

it('names the credential reference and verification endpoint shared by the gate and the script', () => {
  expect(MODEL_CREDENTIAL).toBe('OFFICIAL_KEY')
  expect(MODEL_VERIFY_ENDPOINT).toBe('https://api.deepseek.com/chat/completions')
  expect(deriveKeyRef('acme-gateway')).toBe('ACME_GATEWAY_API_KEY')
  expect(probeEndpointFor('https://gateway.example/v1')).toBe('https://gateway.example/v1/chat/completions')
  expect(probeEndpointFor('https://gateway.example/v1/')).toBe('https://gateway.example/v1/chat/completions')
})

it('extracts an error message only from a failed Remote result', () => {
  expect(remoteFailure(undefined)).toBeUndefined()
  expect(remoteFailure({ ok: true })).toBeUndefined()
  expect(remoteFailure({ ok: false })).toBeUndefined()
  expect(remoteFailure({ ok: false, error: 'refused' })).toBe('refused')
  expect(remoteFailure({ ok: false, error: { message: 'denied' } })).toBe('denied')
  expect(remoteFailure({ ok: false, error: {} })).toBe('远端调用失败')
})

it('reads a model list out of a Host discovery result', () => {
  expect(readDiscoveredModels({ ok: true, value: [{ id: 'a' }, { id: 'b' }] }).models?.map(m => m.id)).toEqual(['a', 'b'])
  expect(readDiscoveredModels({ ok: true, value: [] }).failure).toBeTruthy()
  expect(readDiscoveredModels({ ok: false, error: 'nope' }).failure).toBe('nope')
  expect(readDiscoveredModels({ ok: true, value: 'x' as unknown }).failure).toBeTruthy()
})

it('writes a custom provider route and stores the key under the derived reference', async () => {
  // Blank model: the gate discovers the endpoint, then binds the first advertised model.
  const view = fixture({ modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  // The endpoint is interrogated through the Host, never a renderer fetch.
  expect(view.discoverModels).toHaveBeenCalledWith(MODELS_SETTINGS_NS, expect.objectContaining({ baseURL: 'https://gateway.example/v1', api: 'openai-completions', apiKey: 'sk-test-key' }))
  // Provider declared under the models namespace with the conventional key env.
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ apiKeyEnv: keyRef, api: 'openai-completions', baseURL: 'https://gateway.example/v1', models: [{ id: 'deepseek-chat' }] }) }],
    4,
  )
  expect(view.credentials.set).toHaveBeenCalledWith(keyRef, 'sk-test-key')
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('honours a hand-typed model even when the endpoint advertises a different list', async () => {
  // Manual entry wins: the typed model is bound as-is, discovery is not even needed.
  const view = fixture({ discovered: ['qwen3.8-27b', 'other-model'], modelDraft: 'my-private-model' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.discoverModels).not.toHaveBeenCalled()
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ models: [{ id: 'my-private-model' }] }) }],
    4,
  )
  expect(view.credentials.set).toHaveBeenCalledWith(keyRef, 'sk-test-key')
})

it('binds a hand-typed model even when discovery fails', async () => {
  // A hidden or unreachable /models list must not block a model the user knows by name.
  const view = fixture({ discoverOk: false, discoverMessage: 'CORS blocked', modelDraft: 'deepseek-chat' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.discoverModels).not.toHaveBeenCalled()
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ models: [{ id: 'deepseek-chat' }] }) }],
    4,
  )
})

it('fetches models into the picker without saving, filling an empty field with the first', async () => {
  const view = fixture({ discovered: ['qwen3.8-27b', 'other-model'], modelDraft: '' })
  view.clickFetch()
  await vi.waitFor(() => expect(view.discoverModels).toHaveBeenCalledOnce())
  // Discovery populates the list, auto-fills the first model, and saves nothing yet.
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
  expect(hooks.setters[8]).toHaveBeenCalledWith(['qwen3.8-27b', 'other-model'])
  expect(hooks.setters[7]).toHaveBeenCalledWith('qwen3.8-27b')
})

it('does not overwrite a hand-typed model when fetching the picker', async () => {
  const view = fixture({ discovered: ['qwen3.8-27b', 'other-model'], modelDraft: 'keep-me' })
  view.clickFetch()
  await vi.waitFor(() => expect(view.discoverModels).toHaveBeenCalledOnce())
  expect(hooks.setters[8]).toHaveBeenCalledWith(['qwen3.8-27b', 'other-model'])
  // The typed model is preserved, not replaced by the first discovered id.
  expect(hooks.setters[7]).not.toHaveBeenCalledWith('qwen3.8-27b')
})

it('auto-selects the first discovered model only when the model field is left blank', async () => {
  const view = fixture({ discovered: ['qwen3.8-27b', 'other-model'], modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ models: [{ id: 'qwen3.8-27b' }] }) }],
    4,
  )
})

it('refuses to continue when the model field is blank and discovery fails', async () => {
  const view = fixture({ discoverOk: false, discoverMessage: 'CORS blocked', modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('CORS blocked')))
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
})

it('does not store the key or write the provider when discovery fails', async () => {
  const view = fixture({ discoverOk: false, discoverMessage: 'CORS blocked', modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('CORS blocked')))
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('refuses a blank model when the runtime has no model discovery seam', async () => {
  const view = fixture({ noDiscovery: true, modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('请填写模型名称')))
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
})

it('binds a hand-typed model even when the runtime has no discovery seam', async () => {
  const view = fixture({ noDiscovery: true, modelDraft: 'deepseek-chat' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ models: [{ id: 'deepseek-chat' }] }) }],
    4,
  )
})

it('rolls back the provider when the key cannot be stored', async () => {
  const view = fixture({ setOk: false })
  view.click()
  await vi.waitFor(() => expect(view.settings.mutate).toHaveBeenCalledTimes(2))
  expect(view.settings.mutate).toHaveBeenLastCalledWith(
    MODELS_SETTINGS_NS, [{ op: 'unset', path: ['providers', 'acme-gateway'] }], undefined,
  )
  expect(view.credentials.unset).not.toHaveBeenCalled()
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
})

it('refuses a stored key whose configured flag is not an explicit true', async () => {
  const view = fixture({ describeConfigured: false })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalled())
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
})

it('does not proceed when describing the stored key fails', async () => {
  const view = fixture({ describeOk: false })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalled())
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
})

it('enters only after a model is discovered, the provider is declared and the key stored', async () => {
  const view = fixture({ modelDraft: '' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.discoverModels).toHaveBeenCalledOnce()
  expect(view.settings.mutate).toHaveBeenCalledOnce()
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('does not clean up a key that was never stored', async () => {
  const view = fixture({ setOk: false })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalled())
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('refuses a provider id already occupied by another key reference', async () => {
  const view = fixture({ storedProviders: { 'acme-gateway': { apiKeyEnv: 'SOMEONE_ELSE_API_KEY' } } })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('已被其他配置占用')))
  expect(view.discoverModels).not.toHaveBeenCalled()
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
})

it('keeps a stored key even if dismissing the account fails', async () => {
  const view = fixture({ failDismiss: true })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith('dismiss failed'))
  expect(view.credentials.unset).not.toHaveBeenCalled()
  expect(view.credentials.set).toHaveBeenCalledOnce()
})

it('probes the endpoint on blur with a real chat request and reports a green pass only when the model answers', async () => {
  const view = fixture({ discovered: ['deepseek-chat', 'other'], modelDraft: 'deepseek-chat' })
  view.blurModel()
  await vi.waitFor(() => expect(hooks.setters[9]).toHaveBeenCalledWith('ok'))
  expect(view.probeFetch).toHaveBeenCalledOnce()

  expect(view.probeFetch).toHaveBeenCalledWith(MODEL_PROBE_ROUTE, expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ baseURL: 'https://gateway.example/v1', apiKey: 'sk-test-key', model: 'deepseek-chat' }),
  }))
  // A listing alone no longer decides: the listing channel is not even consulted by the blur probe.
  expect(view.discoverModels).not.toHaveBeenCalled()
  // probeStatus setter is index 9; it must flip to 'ok' and never save anything.
  expect(hooks.setters[9]).toHaveBeenCalledWith('checking')
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
})

it('probes on blur and reports a red failure when the chat request is refused', async () => {
  const view = fixture({ probeOk: false, probeMessage: 'The model `qwen` does not exist', modelDraft: 'deepseek-chat' })
  view.blurModel()
  await vi.waitFor(() => expect(hooks.setters[9]).toHaveBeenCalledWith('fail'))
  expect(hooks.setters[10]).toHaveBeenCalledWith(expect.stringContaining('does not exist'))
  expect(view.settings.mutate).not.toHaveBeenCalled()
})

it('refuses to enter when the saving-time chat probe does not pass', async () => {
  const view = fixture({ probeOk: false, probeMessage: 'The model `qwen` does not exist', modelDraft: 'deepseek-chat' })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('模型验证未通过')))
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
})

it('enters only after the saving-time chat probe passes', async () => {
  const view = fixture({ modelDraft: 'deepseek-chat' })
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.probeFetch).toHaveBeenCalledOnce()
})

it('does not probe when the form is incomplete', async () => {
  const view = fixture({ modelDraft: '' })
  view.blurModel()
  // No model typed -> no probe, status stays idle.
  expect(view.probeFetch).not.toHaveBeenCalled()
  expect(view.discoverModels).not.toHaveBeenCalled()
})


