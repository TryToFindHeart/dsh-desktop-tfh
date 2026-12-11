import { afterEach, expect, it, vi } from 'vitest'
import { MODEL_CREDENTIAL, MODEL_VERIFY_ENDPOINT, remoteFailure } from '../src/client/model-gate.ts'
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

/** Render the gate with a pre-filled key and a configurable credential/fetch fixture. */
function fixture(options: {
  describeValue?: unknown
  setOk?: boolean
  describeOk?: boolean
  status?: number
  body?: unknown
  failDismiss?: boolean
} = {}) {
  const {
    describeValue = { [MODEL_CREDENTIAL]: { configured: true } },
    setOk = true,
    describeOk = true,
    status = 200,
    body = { choices: [{ message: { role: 'assistant', content: 'ok' } }] },
    failDismiss = false,
  } = options
  const snapshot = { profile: 'desktop', required: false, accountPending: true, edition: 'next', restartPending: false, input: { platform: 'darwin' } }
  // useState order in DesktopOnboarding: snapshot, error, revision, busy, apiKey, verification.
  hooks.values = [snapshot, '', 0, false, 'sk-test-key', '']
  hooks.setters = []; hooks.effects = []; hooks.layoutEffects = []
  const credentials = {
    set: vi.fn(async () => setOk ? { ok: true } : { ok: false, error: 'set refused' }),
    describe: vi.fn(async () => describeOk
      ? { ok: true, value: describeValue }
      : { ok: false, error: 'describe refused' }),
    unset: vi.fn(async () => ({ ok: true })),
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
    remote: { credentials },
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
  return { credentials, bridge, click: () => button.props.onClick() }
}

it('names one credential and one verification endpoint shared by the gate and the headless script', () => {
  expect(MODEL_CREDENTIAL).toBe('OFFICIAL_KEY')
  expect(MODEL_VERIFY_ENDPOINT).toBe('https://api.deepseek.com/chat/completions')
})

it('extracts an error message only from a failed Remote result', () => {
  expect(remoteFailure(undefined)).toBeUndefined()
  expect(remoteFailure({ ok: true })).toBeUndefined()
  expect(remoteFailure({ ok: false })).toBeUndefined()
  expect(remoteFailure({ ok: false, error: 'refused' })).toBe('refused')
  expect(remoteFailure({ ok: false, error: { message: 'denied' } })).toBe('denied')
  expect(remoteFailure({ ok: false, error: {} })).toBe('远端调用失败')
})

it('clears a stored key when the verification request fails', async () => {
  const view = fixture({ status: 401 })
  view.click()
  await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
  expect(view.credentials.set).toHaveBeenCalledOnce()
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
  expect(hooks.setters[1]).toHaveBeenCalledWith(expect.stringContaining('HTTP 401'))
})

it('rejects a describe result whose configured flag is not an explicit true', async () => {
  for (const describeValue of [
    {},
    { [MODEL_CREDENTIAL]: {} },
    { [MODEL_CREDENTIAL]: { configured: false } },
    { [MODEL_CREDENTIAL]: { configured: 'yes' } },
  ]) {
    const view = fixture({ describeValue })
    view.click()
    await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
    expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  }
})

it('does not proceed when describing the stored key fails', async () => {
  const view = fixture({ describeOk: false })
  view.click()
  await vi.waitFor(() => expect(view.credentials.unset).toHaveBeenCalledOnce())
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

it('enters only after the key is stored and a real model request succeeds', async () => {
  const view = fixture()
  view.click()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('desktop'))
  expect(globalThis.fetch).toHaveBeenCalledOnce()
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('does not clean up a key that was never stored', async () => {
  const view = fixture({ setOk: false })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalled())
  expect(view.credentials.unset).not.toHaveBeenCalled()
})

it('keeps a verified key even if dismissing the account fails', async () => {
  const view = fixture({ failDismiss: true })
  view.click()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith('dismiss failed'))
  expect(view.credentials.unset).not.toHaveBeenCalled()
})
