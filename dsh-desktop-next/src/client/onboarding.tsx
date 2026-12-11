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
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MODEL_CREDENTIAL, MODEL_VERIFY_ENDPOINT, VERIFY_MODEL, remoteFailure, type ModelRemote, type CredentialDescription } from './model-gate.ts'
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

  /** Save the key through the official credential seam, then prove a real request works. */
  async function verifyAndEnter() {
    if (busy || !snapshot) return
    const key = apiKey.trim()
    if (!key) { setError(zh ? '请输入 API Key。' : 'Enter an API key.'); return }
    setBusy(true); setError(''); setVerification('')
    const remote = (ctx as unknown as { remote: ModelRemote }).remote
    const credential = credentialRef(MODEL_CREDENTIAL)
    let stored = false
    let verified = false
    try {
      const saved = await remote.credentials.set(credential, key)
      const saveFailure = remoteFailure(saved)
      if (saveFailure) throw new Error(saveFailure)
      stored = true
      setVerification(zh ? '密钥已保存，正在验证模型…' : 'Key saved. Verifying the model…')

      const described = await remote.credentials.describe([MODEL_CREDENTIAL])
      const describeFailure = remoteFailure(described)
      if (describeFailure) throw new Error(describeFailure)
      const describedValue = (described as { value?: Record<string, CredentialDescription> } | undefined)?.value
      // Fail closed: only an explicit true proves the key reached the credential store.
      // A missing or non-boolean `configured` is treated as a failed write, not a pass.
      if (describedValue?.[MODEL_CREDENTIAL]?.configured !== true) {
        throw new Error(zh ? '密钥未能写入凭据存储，请重试。' : 'The key was not stored. Please retry.')
      }

      const response = await fetch(MODEL_VERIFY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: VERIFY_MODEL, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false }),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(zh ? `模型验证失败（HTTP ${response.status}）：${detail.slice(0, 300)}`
          : `Model verification failed (HTTP ${response.status}): ${detail.slice(0, 300)}`)
      }
      const body = await response.json().catch(() => null) as { choices?: unknown[] } | null
      if (!body || !Array.isArray(body.choices) || body.choices.length === 0) {
        throw new Error(zh ? '模型返回了空响应，请检查 API Key。' : 'The model returned no completion. Check the API key.')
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
          const removed = await remote.credentials.unset(credential)
          const removeFailure = remoteFailure(removed)
          if (removeFailure) throw new Error(removeFailure)
        } catch {
          // Best-effort cleanup: never mask the original verification error.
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
      <p>{zh ? '这一步无法跳过。密钥会保存在本机凭据存储中，并通过一次真实请求确认模型可用。' : 'This step cannot be skipped. The key is stored in the local credential store and a real request confirms the model works.'}</p>
      <div className="dshDesktopModelFields" style={{ display: 'grid', gap: 12, marginTop: 24 }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{zh ? 'API Key' : 'API key'}</span>
          <input type="password" value={apiKey} autoComplete="off" disabled={busy}
            placeholder={zh ? '请输入 DeepSeek API Key' : 'Enter your DeepSeek API key'}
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
