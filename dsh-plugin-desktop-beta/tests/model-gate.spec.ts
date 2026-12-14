import { afterEach, expect, it, vi } from 'vitest'
import { MODEL_CREDENTIAL, MODEL_VERIFY_ENDPOINT, MODELS_SETTINGS_NS, deriveKeyRef, verifyEndpointFor, remoteFailure } from '../src/client/model-gate.ts'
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

/** Find the primary `Verify and continue` button in the rendered onboarding tree. */
function primaryButton(node: any): any {
  if (!node || typeof node !== 'object') return undefined
  if (node.type === 'button' && node.props?.variant === 'primary') return node
  const children = node.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = primaryButton(child)
      if (found) return found
    }
  } else if (children && typeof children === 'object') {
    return primaryButton(children)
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
  status?: number
  body?: unknown
  failDismiss?: boolean
} = {}) {
  const {
    storedProviders,
    settingsRevision = 4,
    mutateOk = true,
    setOk = true,
    describeConfigured = true,
    describeOk = true,
    status = 200,
    body = { choices: [{ message: { role: 'assistant', content: 'ok' } }] },
    failDismiss = false,
  } = options
  const snapshot = { profile: 'desktop', required: false, accountPending: true, edition: 'next', restartPending: false, input: { platform: 'darwin' } }
  // useState order in DesktopOnboarding: snapshot, error, revision, busy, routeDraft,
  // displayNameDraft, baseURLDraft, modelDraft, apiKey, verification.
  hooks.values = [snapshot, '', 0, false, 'acme-gateway', '', 'https://gateway.example/v1', 'deepseek-chat', 'sk-test-key', '']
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
  const bridge = {
    read: vi.fn(async () => snapshot),
    dismissAccount: vi.fn(async () => { if (failDismiss) throw new Error('dismiss failed') }),
    applyPending: vi.fn(async () => {}),
  }
  vi.stubGlobal('window', { dshDesktopSetup: bridge })
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => 'unauthorized',
    json: async () => body,
  })))
  let Component: (props: any) => any = () => null
  const ctx = {
    remote: { credentials, settings },
    slots: {
      inject: (_name: string, callback: () => void) => callback(),
      register: (_options: unknown, component: typeof Component) => { Component = component },
    },
    locale: { getLocale: () => ({ active: 'zh-CN' }) },
  }
  registerDesktopOnboarding(ctx as any)
  const result = Component({
    bridge, zh: true, ctx, accountStatus: 'signed-out', openLogin: vi.fn(), renderNext: vi.fn(),
    renderLoading: vi.fn(() => 'Loading'), renderSurface: (value: unknown) => value,
  })
  const button = primaryButton(result)
  if (!button) throw new Error('primary button not found')
  return { credentials, settings, bridge, click: () => button.props.onClick() }
}

it('names the credential reference and verification endpoint shared by the gate and the script', () => {
  expect(MODEL_CREDENTIAL).toBe('OFFICIAL_KEY')
  expect(MODEL_VERIFY_ENDPOINT).toBe('https://api.deepseek.com/chat/completions')
  expect(deriveKeyRef('acme-gateway')).toBe('ACME_GATEWAY_API_KEY')
  expect(verifyEndpointFor('https://gateway.example/v1')).toBe('https://gateway.example/v1/chat/completions')
  expect(verifyEndpointFor('https://gateway.example/v1/')).toBe('https://gateway.example/v1/chat/completions')
})

it('extracts an error message only from a failed Remote result', () => {
  expect(remoteFailure(undefined)).toBeUndefined()
  expect(remoteFailure({ ok: true })).toBeUndefined()
  expect(remoteFailure({ ok: false })).toBeUndefined()
  expect(remoteFailure({ ok: false, error: 'refused' })).toBe('refused')
  expect(remoteFailure({ ok: false, error: { message: 'denied' } })).toBe('denied')
  expect(remoteFailure({ ok: false, error: {} })).toBe('远端调用失败')
})

it('writes a custom provider route and stores the key under the derived reference', async () => {
  const view = fixture()
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  // Provider declared under the models namespace with the conventional key env.
  expect(view.settings.mutate).toHaveBeenCalledWith(
    MODELS_SETTINGS_NS,
    [{ op: 'set', path: ['providers', 'acme-gateway'], value: expect.objectContaining({ apiKeyEnv: keyRef, api: 'openai-completions', baseURL: 'https://gateway.example/v1', models: [{ id: 'deepseek-chat' }] }) }],
    4,
  )
  expect(view.credentials.set).toHaveBeenCalledWith(keyRef, 'sk-test-key')
  expect(globalThis.fetch).toHaveBeenCalledOnce()
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('clears the stored key and rolls back the provider when verification fails', async () => {
  const view = fixture({ status: 401 })
  view.click()
  await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
  expect(view.credentials.set).toHaveBeenCalledOnce()
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
  // Provider rolled back after a verified-false failure.
  expect(view.settings.mutate).toHaveBeenLastCalledWith(
    MODELS_SETTINGS_NS, [{ op: 'unset', path: ['providers', 'acme-gateway'] }], undefined,
  )
  expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('HTTP 401'))
})

it('refuses a stored key whose configured flag is not an explicit true', async () => {
  const view = fixture({ describeConfigured: false })
  view.click()
  await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
})

it('does not proceed when describing the stored key fails', async () => {
  const view = fixture({ describeOk: false })
  view.click()
  await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

it('enters only after the provider is declared, the key stored, and a real request succeeds', async () => {
  const view = fixture()
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(view.settings.mutate).toHaveBeenCalledOnce()
  expect(globalThis.fetch).toHaveBeenCalledOnce()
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
  expect(view.settings.mutate).not.toHaveBeenCalled()
  expect(view.credentials.set).not.toHaveBeenCalled()
})

it('keeps a verified key even if dismissing the account fails', async () => {
  const view = fixture({ failDismiss: true })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith('dismiss failed'))
  expect(view.credentials.unset).not.toHaveBeenCalled()
})
