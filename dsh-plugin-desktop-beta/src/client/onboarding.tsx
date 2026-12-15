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
import { MODELS_SETTINGS_NS, credentialRef, deriveKeyRef, remoteFailure, readDiscoveredModels, type ModelRemote, type CredentialDescription } from './model-gate.ts'
import { MODEL_PROBE_ROUTE, type ModelProbeReply } from '../model-probe.ts'
import type { DesktopOnboardingBridge, DesktopOnboardingSnapshot } from '../../../dsh-plugin-desktop/src/setup-onboarding-bridge.ts'
import { ONBOARDING_STYLE_ATTRIBUTE } from './onboarding-style-scope.ts'

/**
 * Ask the Host to make one real chat-completions request against the typed
 * endpoint and report whether it answered.
 * @param request - the typed base URL, API key and model.
 * @returns the Host reply, or the reason the probe route itself could not answer.
 */
async function requestModelProbe(request: { baseURL: string; apiKey: string; model: string }): Promise<ModelProbeReply> {
  try {
    const response = await fetch(MODEL_PROBE_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => undefined) as { error?: unknown } | undefined
      const message = typeof detail?.error === 'string' && detail.error ? detail.error : `探活请求失败（HTTP ${String(response.status)}）`
      return { ok: false, error: message }
    }
    const payload = await response.json() as { ok?: unknown; error?: unknown } | null
    if (payload?.ok === true) return { ok: true }
    return { ok: false, error: typeof payload?.error === 'string' && payload.error ? payload.error : '探活失败' }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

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
  const [availableModels, setAvailableModels] = useState<readonly string[]>([])
  const [probeStatus, setProbeStatus] = useState<'idle' | 'checking' | 'ok' | 'fail'>('idle')
  const [probeMessage, setProbeMessage] = useState('')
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
   * Fetch the endpoint's advertised models into the picker without saving anything.
   *
   * Uses the same Host-side `discoverModels` channel as binding, so an endpoint that
   * omits CORS headers still lists its models here. The result populates a datalist
   * the user can pick from; they may still type a model name by hand instead.
   */
  async function fetchModels() {
    if (busy) return
    const baseURL = baseURLDraft.trim()
    const key = apiKey.trim()
    if (!baseURL) { setError(zh ? '请先填写 API 地址。' : 'Enter the API base URL first.'); return }
    if (!/^https?:\/\//u.test(baseURL)) { setError(zh ? 'API 地址必须以 http:// 或 https:// 开头。' : 'The API base URL must start with http:// or https://.'); return }
    setBusy(true); setError(''); setVerification('')
    const remote = (ctx as unknown as { remote: ModelRemote }).remote
    try {
      if (!remote.llm?.discoverModels) {
        throw new Error(zh ? '当前运行时不支持模型发现，请直接手动填写模型名称。' : 'This runtime cannot discover models; type the model name manually.')
      }
      setVerification(zh ? '正在获取可用模型…' : 'Fetching available models…')
      const discovery = await remote.llm.discoverModels(MODELS_SETTINGS_NS, { baseURL, api: 'openai-completions', apiKey: key })
      const { models, failure } = readDiscoveredModels(discovery)
      if (failure || !models) throw new Error(failure ?? (zh ? '获取模型失败' : 'Model discovery failed'))
      const ids = models.map(model => model.id)
      setAvailableModels(ids)
      if (!modelDraft.trim() && ids[0]) setModelDraft(ids[0])
      setVerification(zh ? `已获取 ${ids.length} 个模型，可从下拉中选择，或直接手动填写。` : `Found ${ids.length} model(s). Pick one below, or type a name manually.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setVerification('')
    } finally {
      setBusy(false)
    }
  }

  /**
   * Real chat probe for a hand-typed model, run on blur.
   *
   * A hand-typed model name is honoured as-is when binding (the user's choice wins),
   * but a reachability answer is only an honest signal when it proves the endpoint
   * will actually serve a reply for THIS model. Asking the Host to discover the
   * endpoint's model list is not that signal: a gateway can list many models and
   * still answer 404 for the one the user typed (or for a typo'd name). The Host
   * therefore makes one tiny chat-completions request and a pass is reported only
   * when that request succeeds. A failure is a red hint; it never blocks saving —
   * the user may knowingly continue.
   */
  async function probeModel() {
    if (busy || probeStatus === 'checking') return
    const baseURL = baseURLDraft.trim()
    const key = apiKey.trim()
    const wanted = modelDraft.trim()
    if (!baseURL || !key || !wanted) { setProbeStatus('idle'); setProbeMessage(''); return }
    if (!/^https?:\/\//u.test(baseURL)) { setProbeStatus('fail'); setProbeMessage(zh ? 'API 地址必须以 http:// 或 https:// 开头' : 'The API base URL must start with http:// or https://'); return }
    setProbeStatus('checking'); setProbeMessage('')
    const reply = await requestModelProbe({ baseURL, apiKey: key, model: wanted })
    if (reply.ok) {
      setProbeStatus('ok')
      setProbeMessage(zh ? '已通过：该模型实际回复了一次' : 'Passed: the model answered a chat request')
      return
    }
    setProbeStatus('fail')
    setProbeMessage(reply.error || (zh ? '端点探测失败' : 'Endpoint probe failed'))
  }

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
    const key = apiKey.trim()
    // Validate every field the route cannot default before touching the store.
    if (!route) { setError(zh ? '请填写 Provider ID。' : 'Enter a Provider ID.'); return }
    if (!/^[a-z][a-z0-9-]*$/u.test(route)) { setError(zh ? 'Provider ID 必须以小写字母开头，仅含小写字母、数字和连字符。' : 'Provider ID must start with a lowercase letter and contain only lowercase letters, digits and hyphens.'); return }
    if (!baseURL) { setError(zh ? '请填写 API 地址。' : 'Enter the API base URL.'); return }
    if (!/^https?:\/\//u.test(baseURL)) { setError(zh ? 'API 地址必须以 http:// 或 https:// 开头。' : 'The API base URL must start with http:// or https://.'); return }
    if (!key) { setError(zh ? '请填写 API Key。' : 'Enter an API key.'); return }
    setBusy(true); setError(''); setVerification('')
    const remote = (ctx as unknown as { remote: ModelRemote }).remote
    const keyRef = credentialRef(deriveKeyRef(route))
    let stored = false
    let providerWritten = false
    try {
      // A route id this gate already owns — a provider whose key env is EXACTLY the one
      // this gate derives (`deriveKeyRef(route)`) — is an idempotent re-bind (retry after
      // a failed attempt, or a deliberate update) and is overwritten in place. A different
      // provider that merely shares the route but reads a different key env was created by
      // the user on the Models page, so refuse rather than silently repoint or orphan it.
      // (The check is not vacuous: `existing.apiKeyEnv` is whatever the stored provider
      // declares, which for a hand-made provider need not be our derived reference.)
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

      // 1) Discover the endpoint's models through the Host, not a renderer fetch.
      //    A renderer fetch is dropped by the browser whenever the provider omits an
      //    Access-Control-Allow-Origin header for the desktop origin — the original
      //    "Failed to fetch". The Host is a plain Node process with no CORS policy, so
      //    asking it to interrogate the endpoint always works and also gives us the
      //    "fetch available models" the Models page offers. The key is passed as a
      //    one-shot credential the Host never stores, so nothing is persisted yet.
      //    A model the user typed by hand is always honoured as-is — the user's choice
      //    wins, even if the endpoint's list is unavailable or does not advertise it
      //    (an endpoint may hide its list or add models on the fly). Discovery only
      //    fills an empty field (first advertised model) or populates the dropdown.
      const typedModel = modelDraft.trim()
      let chosenModelId = typedModel
      if (!chosenModelId && remote.llm?.discoverModels) {
        setVerification(zh ? '正在获取可用模型…' : 'Fetching available models…')
        const discovery = await remote.llm.discoverModels(MODELS_SETTINGS_NS, { baseURL, api: 'openai-completions', apiKey: key })
        const { models, failure: discoveryFailure } = readDiscoveredModels(discovery)
        if (discoveryFailure || !models) {
          throw new Error(discoveryFailure ?? (zh ? '获取模型失败，请手动填写模型名称。' : 'Model discovery failed; type the model name manually.'))
        }
        const ids = models.map(model => model.id)
        setAvailableModels(ids)
        // Empty field: fall back to the first advertised model and show it.
        chosenModelId = ids[0] ?? ''
        if (chosenModelId) setModelDraft(chosenModelId)
        setVerification(zh ? `已获取 ${models.length} 个模型，正在保存供应商…` : `Found ${models.length} model(s). Saving the provider…`)
      }
      if (!chosenModelId) {
        throw new Error(zh ? '请填写模型名称，或点击「获取模型」后从下拉中选择。' : 'Enter a model name, or click “Fetch models” and pick one.')
      }
      const chosenModel = { id: chosenModelId }

      // 3) Declare the route in the configurable provider directory, fenced by the
      //    revision just read (when the namespace already exists) so a concurrent write
      //    is refused instead of overwritten. A first-time namespace has no revision to
      //    fence, so undefined opens the namespace as expected.
      const profile = { displayName: displayNameDraft.trim() || route, apiKeyEnv: keyRef, api: 'openai-completions', baseURL, models: [{ id: chosenModel.id }] }
      const written = await remote.settings.mutate(MODELS_SETTINGS_NS, [{ op: 'set', path: ['providers', route], value: profile }], target?.revision)
      const writeFailure = remoteFailure(written)
      if (writeFailure) throw new Error(writeFailure)
      providerWritten = true

      // 4) Store the key the route reads.
      const saved = await remote.credentials.set(keyRef, key)
      const saveFailure = remoteFailure(saved)
      if (saveFailure) throw new Error(saveFailure)
      stored = true

      // Fail closed: only an explicit true proves the key reached the credential store.
      const described = await remote.credentials.describe([keyRef])
      const describeFailure = remoteFailure(described)
      if (describeFailure) throw new Error(describeFailure)
      const describedValue = (described as { value?: Record<string, CredentialDescription> } | undefined)?.value
      if (describedValue?.[keyRef]?.configured !== true) {
        throw new Error(zh ? '密钥未能写入凭据存储，请重试。' : 'The key was not stored. Please retry.')
      }

      // 5) Prove the route actually serves a chat reply for THIS model before entering.
      //    Discovery only list the endpoint's models, so it cannot prove the one the user
      //    typed answers. A failed probe leaves the user on the gate with the reason.
      setVerification(zh ? '正在验证模型能否正常对话…' : 'Verifying that the model answers a chat request…')
      const probe = await requestModelProbe({ baseURL, apiKey: key, model: chosenModel.id })
      if (!probe.ok) {
        throw new Error(zh ? `模型验证未通过：${probe.error}` : `Model verification failed: ${probe.error}`)
      }

      setVerification(zh ? `供应商「${profile.displayName}」已就绪，正在进入…` : `Provider “${profile.displayName}” is ready. Opening…`)
      await bridge.dismissAccount(snapshot.profile)
      const next = snapshot.restartPending ? pendingSnapshot(await bridge.read()) : null
      setSnapshot(next)
    } catch (cause) {
      // Roll back a provider entry this attempt created, so a failed bind leaves the
      // directory as it was instead of pointing at a route with no usable key. (The
      // key is written last, so a discovery or write failure never leaves a stored key.)
      if (providerWritten && !stored) {
        try {
          await remote.settings.mutate(MODELS_SETTINGS_NS, [{ op: 'unset', path: ['providers', route] }], undefined)
        } catch {
          // Best-effort rollback: never mask the original error.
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
      <p>{zh ? '这一步无法跳过。可以把任意兼容 OpenAI 协议的模型供应商接入进来，配置会写入本机；点下面的按钮会先从该供应商拉取可用模型，再保存为自定义供应商。' : 'This step cannot be skipped. Connect any OpenAI-compatible model provider; its configuration is stored locally. The button below first fetches the provider\'s available models, then saves it as a custom provider.'}</p>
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
          <span>{zh ? '模型名称（可手动填写，或点右侧按钮获取后从下拉选择）' : 'Model name (type it, or fetch and pick from the list)'}</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <input type="text" value={modelDraft} autoComplete="off" disabled={busy}
              list="dshDesktopModelOptions"
              placeholder="deepseek-chat"
              onChange={event => { setModelDraft(event.target.value); setProbeStatus('idle'); setProbeMessage('') }}
              onBlur={() => { void probeModel() }}
              style={{ flex: 1, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsh-border, #888)', background: 'transparent', color: 'inherit' }} />
            <datalist id="dshDesktopModelOptions">
              {(availableModels ?? []).map(id => <option key={id} value={id} />)}
            </datalist>
            <Button variant="outline" disabled={busy} onClick={() => { void fetchModels() }}>
              {zh ? '获取模型' : 'Fetch models'}
            </Button>
          </span>
          {probeStatus === 'checking' && <span role="status" style={{ fontSize: 12, opacity: 0.8 }}>{zh ? '● 正在验证模型能否对话…' : '● Verifying that the model answers…'}</span>}
          {probeStatus === 'ok' && <span role="status" style={{ fontSize: 12, color: 'var(--dsh-success, #16a34a)' }}>● {probeMessage}</span>}
          {probeStatus === 'fail' && <span role="alert" style={{ fontSize: 12, color: 'var(--dsh-error, #dc2626)' }}>● {probeMessage}</span>}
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
          {busy ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存并进入' : 'Save and continue')}
        </Button>
      </div>
    </div>
  </section>)
}
