/**
 * Shared vocabulary for the mandatory model gate.
 *
 * The main-window continuation and the headless verification script must address the
 * same credential and the same verification endpoint. Keeping them here prevents a
 * change to one side from silently leaving the other side validating a dead route.
 */

/** The credential reference the official DeepSeek model route reads. */
export const MODEL_CREDENTIAL = 'OFFICIAL_KEY'

/** The official endpoint used only to prove the stored key can actually call a model. */
export const VERIFY_BASE_URL = 'https://api.deepseek.com'
export const VERIFY_MODEL = 'deepseek-chat'
export const MODEL_VERIFY_ENDPOINT = `${VERIFY_BASE_URL}/chat/completions`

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
