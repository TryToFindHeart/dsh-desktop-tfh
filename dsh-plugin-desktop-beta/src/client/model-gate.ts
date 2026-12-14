/**
 * Shared vocabulary for the mandatory model gate.
 *
 * The main-window continuation and the headless verification script must address the
 * same credential and the same verification endpoint. Keeping them here prevents a
 * change to one side from silently leaving the other side validating a dead route.
 */

/** The credential reference the official DeepSeek model route reads. */
export const MODEL_CREDENTIAL = 'OFFICIAL_KEY'

/**
 * A POSIX shell identifier: the shape every credential reference takes.
 *
 * `@deepseek-ai/dsh-credentials` owns this grammar and its `credentialRef` guard, but that
 * package is a Host-only module and is absent from the browser module table. The model gate
 * runs in the main window, so it restates the guard here instead of importing the Host package
 * (which would fail the client bundle at load). The branded ref is just the validated string.
 */
const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u

/**
 * Brand a raw string as a credential reference, matching the official seam's guard.
 * @param value - candidate reference; a POSIX shell identifier such as `DEEPSEEK_API_KEY`.
 * @returns the same string once it names a valid reference.
 * @throws TypeError when the value is not a valid reference name.
 */
export function credentialRef(value: string): string {
  if (!CREDENTIAL_REF_PATTERN.test(value)) throw new TypeError(`credential ref "${value}" must match ${String(CREDENTIAL_REF_PATTERN)}`)
  return value
}

/** The official endpoint used only to prove the stored key can actually call a model. */
export const VERIFY_BASE_URL = 'https://api.deepseek.com'
export const VERIFY_MODEL = 'deepseek-chat'
export const MODEL_VERIFY_ENDPOINT = `${VERIFY_BASE_URL}/chat/completions`

/**
 * The settings namespace that owns the pi-ai provider routes.
 *
 * The guided binding writes a real custom provider (a `providers` entry under this
 * namespace) — the exact shape and namespace the Models settings page writes
 * (`CustomProviderCard` uses `NS = 'llm-pi-ai'`). It is NOT `settings.models`,
 * which is only the Models page's own i18n dictionary namespace.
 */
export const MODELS_SETTINGS_NS = 'llm-pi-ai'

/**
 * Derive the credential reference a custom provider route reads.
 *
 * Mirrors the Models page's own convention so a route declared here resolves the
 * same key the editor would: `acme-gateway` → `ACME_GATEWAY_API_KEY`.
 * @param route - the provider route id (e.g. `acme-gateway`).
 * @returns the conventional credential reference name.
 */
export function deriveKeyRef(route: string): string {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}_API_KEY`
}

/**
 * Build the chat-completions endpoint a custom provider route is probed at.
 * @param baseUrl - the provider's API base URL as the user typed it (may end in `/`).
 * @returns the full chat-completions URL to POST a one-message probe to.
 */
export function verifyEndpointFor(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '')
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`
}

/**
 * The slice of the credential service the model gate uses. The official
 * `CredentialsController` ships with the installed DSH runtime, so `set`, `describe`
 * and `unset` are its real methods; they are restated here only to keep the gate
 * testable with a small Remote fixture without standing up the generated client.
 */
export type ModelRemote = {
  credentials: {
    set(ref: unknown, value: string): Promise<unknown>
    describe(refs: string[]): Promise<unknown>
    unset(ref: unknown): Promise<unknown>
  }
  /**
   * The settings write seam the Models page uses. `mutate` applies ordered path
   * operations to one namespace, so the guided binding can declare a provider
   * route exactly as the Models page does.
   */
  settings: {
    mutate(ns: string, ops: readonly { op: string; path: readonly string[]; value?: unknown }[], expectedRevision?: number): Promise<unknown>
    /** Describe every registered namespace, so the gate can inspect the stored providers and their revision. */
    describe(): Promise<unknown>
  }
  /**
   * The Host-side model discovery seam the Models page uses. Present on the
   * installed runtime's Remote gateway as `llm`. Optional in the type so a small
   * test fixture without it still compiles; the gate checks for it at runtime.
   */
  llm?: ModelDiscoveryRemote
}

/** One model entry as advertised by the endpoint during discovery. */
export type DiscoveredModel = {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: readonly string[]
}

/**
 * The slice of the LLM discovery remote the model gate uses.
 *
 * The onboarding originally probed the endpoint with a bare `fetch` from the
 * renderer. That is blocked the moment the provider endpoint omits an
 * `Access-Control-Allow-Origin` header for the desktop origin — the browser drops
 * the response and the gate can only surface a generic `Failed to fetch`. The
 * official Models page never does this: it asks the Host-side discovery seam
 * (`ctx.remote.llm.discoverModels`) to interrogate the endpoint, and the Host is a
 * plain Node process with no CORS policy. Routing the gate through the same seam
 * fixes the failure and doubles as the "fetch available models" feature.
 */
export type ModelDiscoveryRemote = {
  /**
   * Ask the Host to list the models an endpoint advertises.
   * @param settingsNs - namespace whose registered discovery adapter serves this probe (`llm-pi-ai`).
   * @param request - endpoint, wire protocol and a one-shot credential the Host does not store.
   * @returns a Host result carrying the model list, or a failure to surface.
   */
  discoverModels(settingsNs: string, request: {
    provider?: string
    baseURL?: string
    api?: string
    apiKey?: string
  }): Promise<unknown>
}

export type CredentialDescription = { configured?: boolean }

/** Extracts an error message from an official Remote result, if it failed. */
export function remoteFailure(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const value = result as { ok?: unknown; error?: unknown }
  if (value.ok !== false || value.error === undefined) return undefined
  if (typeof value.error === 'string') return value.error
  if (typeof value.error === 'object' && value.error !== null && 'message' in value.error) {
    const message = (value.error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return '远端调用失败'
}

/**
 * Read the model list out of a Host discovery result.
 *
 * `ctx.remote.llm.discoverModels` resolves to a `LlmResult`: `{ ok: true, value: DiscoveredModel[] }`
 * on success, or `{ ok: false, error }` when the endpoint refused or failed. This normalises that
 * shape and {@link remoteFailure} into a plain outcome the gate can branch on.
 * @param result - the raw value `discoverModels` resolved to.
 * @returns `models` on success, or `failure` with a message to show the user.
 */
export function readDiscoveredModels(result: unknown): { models?: DiscoveredModel[]; failure?: string } {
  const failure = remoteFailure(result)
  if (failure) return { failure }
  const value = (result as { value?: unknown } | undefined)?.value
  if (!Array.isArray(value)) return { failure: '模型发现返回了意外结果' }
  const models = value.filter((entry): entry is DiscoveredModel =>
    !!entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string' && (entry as { id: string }).id.length > 0)
  if (models.length === 0) return { failure: '端点未返回任何可用模型' }
  return { models }
}
