/**
 * Continue the official onboarding in the main window after Desktop setup.
 *
 * SystemYuan turns the old skippable account step into a mandatory model gate:
 * an API key is saved through the official credential seam and verified with a
 * real model request before the Desktop setup is dismissed. There is no "skip".
 */
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings-account/client'
import { Button, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { MODELS_SETTINGS_NS, credentialRef, deriveKeyRef, remoteFailure, verifyEndpointFor, type ModelRemote, type CredentialDescription } from './model-gate.ts'
import type { DesktopOnboardingBridge, DesktopOnboardingSnapshot } from '../../../dsh-plugin-desktop/src/setup-onboarding-bridge.ts'
import { ONBOARDING_STYLE_ATTRIBUTE } from './onboarding-style-scope.ts'

/** The main window's part of the onboarding bridge. It never submits setup choices. */
type AccountContinuationBridge = Omit<DesktopOnboardingBridge, 'finish'>

function pendingSnapshot(value: DesktopOnboardingSnapshot | null): DesktopOnboardingSnapshot | null {
  return value?.accountPending || value?.restartPending ? value : null
}

/** Mounted onboarding style scopes; the last one to unmount clears the root mark. */
let styleScopes = 0

/** Marks the document root, activating the onboarding-only stylesheet while this element is mounted. */
export function OnboardingStyleScope(): null {
  useLayoutEffect(() => {
    const root = document.documentElement
    styleScopes += 1
    root.setAttribute(ONBOARDING_STYLE_ATTRIBUTE, '')
    return () => {
      styleScopes -= 1
      if (styleScopes === 0) root.removeAttribute(ONBOARDING_STYLE_ATTRIBUTE)
    }
  }, [])
  return null
}

export function registerDesktopOnboarding(ctx: Context): void {
  const bridge = (window as unknown as { dshDesktopSetup?: AccountContinuationBridge }).dshDesktopSetup
  if (!bridge) return
  ctx.slots.inject('onboarding.desktop.before', () => ctx.slots.register({
    name: 'onboarding.desktop.before', inject: () => ({ bridge, zh: ctx.locale.getLocale().active.startsWith('zh'), ctx }),
  }, DesktopOnboarding))
}

function DesktopOnboarding({ bridge, zh, ctx, renderSurface, renderLoading, renderNext, accountStatus }: PropsRuntime<'onboarding.desktop.before'> & {
  bridge: AccountContinuationBridge; zh: boolean; ctx: Context
}) {
  const [snapshot, setSnapshot] = useState<DesktopOnboardingSnapshot | null>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [routeDraft, setRouteDraft] = useState('')
  const [displayNameDraft, setDisplayNameDraft] = useState('')
  const [baseURLDraft, setBaseURLDraft] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [verification, setVerification] = useState('')
  // Desktop content and its loading state occupy the official surface with the onboarding-only
  // styles; the official flow returned by renderNext keeps the ordinary shell styles.
  const surface = (children: ReactNode) => <>{renderSurface(children)}<OnboardingStyleScope /></>
  const loading = () => <>{renderLoading()}<OnboardingStyleScope /></>
  useEffect(() => {
    let disposed = false
    void bridge.read().then(value => {
      if (disposed) return
      setError('')
      setSnapshot(pendingSnapshot(value))
    }).catch(cause => { if (!disposed) setError(String(cause)) })
    return () => { disposed = true }
  }, [bridge, revision])
  useEffect(() => {
    if (!snapshot?.accountPending || accountStatus !== 'credential-stored') return
    let disposed = false
    void bridge.dismissAccount(snapshot.profile).then(async () => {
      const next = snapshot.restartPending ? pendingSnapshot(await bridge.read()) : null
      if (!disposed) setSnapshot(next)
    }).catch(cause => { if (!disposed) setError(String(cause)) })
    return () => { disposed = true }
  }, [bridge, snapshot, accountStatus])

  /**
   * Bind a real custom model provider, then prove the endpoint answers a request.
   *
   * This writes a `providers` entry under the Models settings namespace (the same
   * shape the Models settings page writes) and stores the key under the conventional
   * reference, so the route resolves exactly as if the user added it by hand. The
   * official `OFFICIAL_KEY` route is no longer touched: binding is by custom provider.
   */
  async function verifyAndEnter() {
    if (busy || !snapshot) return
    const route = routeDraft.trim()
    const baseURL = baseURLDraft.trim()
    const model = modelDraft.trim()
    const key = apiKey.trim()
    // Validate every field the route cannot default before touching the store.
    if (!route) { setError(zh ? '请填写 Provider ID。' : 'Enter a Provider ID.'); return }
    if (!/^[a-z][a-z0-9-]*$/u.test(route)) { setError(zh ? 'Provider ID 必须以小写字母开头，仅含小写字母、数字和连字符。' : 'Provider ID must start with a lowercase letter and contain only lowercase letters, digits and hyphens.'); return }
    if (!baseURL) { setError(zh ? '请填写 API 地址。' : 'Enter the API base URL.'); return }
    if (!/^https?:\/\//u.test(baseURL)) { setError(zh ? 'API 地址必须以 http:// 或 https:// 开头。' : 'The API base URL must start with http:// or https://.'); return }
    if (!model) { setError(zh ? '请填写模型名称。' : 'Enter a model name.'); return }
    if (!key) { setError(zh ? '请填写 API Key。' : 'Enter an API key.'); return }
    setBusy(true); setError(''); setVerification('')
    const remote = (ctx as unknown as { remote: ModelRemote }).remote
    const keyRef = credentialRef(deriveKeyRef(route))
    const endpoint = verifyEndpointFor(baseURL)
    let stored = false
    let providerWritten = false
    let verified = false
    try {
      // A route id this gate already owns (same key reference) is an idempotent
      // re-bind — retry after a failed attempt, or a deliberate update — and is
      // overwritten in place. A different route that merely shares the id belongs to
      // the user, so refuse rather than silently repoint or orphan its credential.
      const describedSettings = await remote.settings.describe()
      const describeSettingsFailure = remoteFailure(describedSettings)
      if (describeSettingsFailure) throw new Error(describeSettingsFailure)
      const namespaces = (describedSettings as { value?: { namespaces?: readonly { ns?: string; value?: unknown; revision?: number }[] } } | undefined)?.value?.namespaces ?? []
      const target = namespaces.find(ns => ns.ns === MODELS_SETTINGS_NS)
      const existingProviders = (target?.value as { providers?: Record<string, { apiKeyEnv?: string }> } | undefined)?.providers
      const existing = existingProviders && Object.prototype.hasOwnProperty.call(existingProviders, route)
        ? existingProviders[route]
        : undefined
      if (existing && existing.apiKeyEnv !== keyRef) {
        throw new Error(zh ? `供应商 ID「${route}」已被其他配置占用，请换一个。` : `Provider ID “${route}” is already used by another provider. Choose another.`)
      }

      // 1) Declare the route in the configurable provider directory, fenced by the
      // revision just read so a concurrent write is refused instead of overwritten.
      const profile = { displayName: displayNameDraft.trim() || route, apiKeyEnv: keyRef, api: 'openai-completions', baseURL, models: [{ id: model }] }
      const written = await remote.settings.mutate(MODELS_SETTINGS_NS, [{ op: 'set', path: ['providers', route], value: profile }], target?.revision)
      const writeFailure = remoteFailure(written)
      if (writeFailure) throw new Error(writeFailure)
      providerWritten = true
      setVerification(zh ? '供应商已添加，正在保存密钥…' : 'Provider added. Saving the key…')

      // 2) Store the key the route reads.
      const saved = await remote.credentials.set(keyRef, key)
      const saveFailure = remoteFailure(saved)
      if (saveFailure) throw new Error(saveFailure)
      stored = true
      setVerification(zh ? '密钥已保存，正在验证模型…' : 'Key saved. Verifying the model…')

      // Fail closed: only an explicit true proves the key reached the credential store.
      const described = await remote.credentials.describe([keyRef])
      const describeFailure = remoteFailure(described)
      if (describeFailure) throw new Error(describeFailure)
      const describedValue = (described as { value?: Record<string, CredentialDescription> } | undefined)?.value
      if (describedValue?.[keyRef]?.configured !== true) {
        throw new Error(zh ? '密钥未能写入凭据存储，请重试。' : 'The key was not stored. Please retry.')
      }

      // 3) Prove the endpoint answers a real chat-completions request.
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false }),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(zh ? `模型验证失败（HTTP ${response.status}）：${detail.slice(0, 300)}`
          : `Model verification failed (HTTP ${response.status}): ${detail.slice(0, 300)}`)
      }
      const body = await response.json().catch(() => null) as { choices?: unknown[] } | null
      if (!body || !Array.isArray(body.choices) || body.choices.length === 0) {
        throw new Error(zh ? '模型返回了空响应，请检查 API Key 与模型名。' : 'The model returned no completion. Check the API key and model name.')
      }
      verified = true

      setVerification(zh ? '验证通过，正在进入…' : 'Verified. Opening…')
      await bridge.dismissAccount(snapshot.profile)
      const next = snapshot.restartPending ? pendingSnapshot(await bridge.read()) : null
      setSnapshot(next)
    } catch (cause) {
      // A key that was written but never proved usable must not linger in the
      // credential store; remove it so a failed gate leaves no active key behind.
      if (stored && !verified) {
        try {
          const removed = await remote.credentials.unset(keyRef)
          const removeFailure = remoteFailure(removed)
          if (removeFailure) throw new Error(removeFailure)
        } catch {
          // Best-effort cleanup: never mask the original verification error.
        }
      }
      // Roll back a provider entry this attempt created, so a failed bind leaves the
      // directory as it was instead of pointing at a route with no usable key.
      if (providerWritten && !verified) {
        try {
          await remote.settings.mutate(MODELS_SETTINGS_NS, [{ op: 'unset', path: ['providers', route] }], undefined)
        } catch {
          // Best-effort rollback: never mask the original verification error.
        }
      }
      setError(cause instanceof Error ? cause.message : String(cause))
      setVerification('')
    } finally {
      setBusy(false)
    }
  }

  if (error) return surface(<div role="alert" style={{ padding: 48 }}>
    <p>{error}</p><Button onClick={() => { setError(''); setVerification(''); setSnapshot(undefined); refresh(value => value + 1) }}>{zh ? '重试' : 'Retry'}</Button>
  </div>)
  if (snapshot === undefined) return loading()
  if (snapshot === null) return renderNext()
  if (!snapshot.accountPending) {
    // Use the official transient portal; onboarding-only styles are inactive
    // once this continuation returns to the ordinary shell.
    const apply = async () => {
      if (busy || !bridge.applyPending) return
      setBusy(true)
      try { await bridge.applyPending(snapshot.profile); setSnapshot(null) }
      catch (cause) { setError(String(cause)) }
      finally { setBusy(false) }
    }
    return <>{renderNext()}<Toast tone="success" holdMs={8000}
      text={zh ? '桌面设置已保存，下次重启后生效。' : 'Desktop settings saved. They will take effect after restarting.'}
      actions={[{ label: zh ? '立即重启' : 'Restart now', onClick: () => { void apply() } }]}
      onDone={() => { setSnapshot(null) }} /></>
  }
  if (accountStatus === 'credential-stored') return loading()

  return surface(<section className="dshDesktopAccountSetup" aria-labelledby="desktop-model-title" aria-busy={busy}>
    <div>
      <h1 id="desktop-model-title">{zh ? '模型设置' : 'Model setup'}</h1>
      <p>{zh ? `为 Profile「${snapshot.profile}」绑定模型。必须设置并验证通过，才能进入系统院智能体。` : `Connect a model for Profile “${snapshot.profile}”. Setup and verification are required before SystemYuan can be used.`}</p>
      <p>{zh ? '这一步无法跳过。可以把任意兼容 OpenAI 协议的模型供应商接入进来，配置会写入本机，并通过一次真实请求确认模型可用。' : 'This step cannot be skipped. Connect any OpenAI-compatible model provider; its configuration is stored locally and a real request confirms it works.'}</p>
      <div className="dshDesktopModelFields" style={{ display: 'grid', gap: 12, marginTop: 24 }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? 'Provider ID' : 'Provider ID'}</span>
          <input type="text" value={routeDraft} autoComplete="off" disabled={busy}
            placeholder="acme-gateway"
            onChange={event => setRouteDraft(event.target.value)}
            style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? '显示名称' : 'Display name'}</span>
          <input type="text" value={displayNameDraft} autoComplete="off" disabled={busy}
            placeholder={zh ? '显示名称（可选）' : 'Display name (optional)'}
            onChange={event => setDisplayNameDraft(event.target.value)}
            style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? 'API 地址' : 'API base URL'}</span>
          <input type="text" value={baseURLDraft} autoComplete="off" disabled={busy}
            placeholder="https://gateway.example/v1"
            onChange={event => setBaseURLDraft(event.target.value)}
            style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? '模型名称' : 'Model name'}</span>
          <input type="text" value={modelDraft} autoComplete="off" disabled={busy}
            placeholder="deepseek-chat"
            onChange={event => setModelDraft(event.target.value)}
            style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? 'API 密钥' : 'API key'}</span>
          <input type="password" value={apiKey} autoComplete="off" disabled={busy}
            placeholder={zh ? '输入 API 密钥' : 'Enter the API key'}
            onChange={event => setApiKey(event.target.value)}
            style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
        </label>
      </div>
      {accountStatus === 'error' && <p role="alert">{zh ? '暂时无法读取账号状态，但模型设置仍可完成。' : 'Account status is unavailable, but model setup can still proceed.'}</p>}
      {verification && <p role="status">{verification}</p>}
      <div className="dshDesktopAccountActions">
        <Button variant="primary" disabled={busy} onClick={() => { void verifyAndEnter() }}>
          {busy ? (zh ? '验证中…' : 'Verifying…') : (zh ? '验证并进入' : 'Verify and continue')}
        </Button>
      </div>
    </div>
  </section>)
}
