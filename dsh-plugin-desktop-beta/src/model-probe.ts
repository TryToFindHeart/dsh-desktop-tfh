/**
 * Host route for the model gate's real chat probe: one tiny chat-completions
 * request against the endpoint the user typed. Shared by the Host and the
 * renderer, so this module imports nothing.
 */

/** Host route answering (POST `{ baseURL, apiKey, model }`) whether a chat request succeeds. */
export const MODEL_PROBE_ROUTE = '/api/desktop-next/model-probe'

/** Request body of {@link MODEL_PROBE_ROUTE}. */
export interface ModelProbeRequest {
  readonly baseURL: string
  readonly apiKey: string
  readonly model: string
}

/** Reply of {@link MODEL_PROBE_ROUTE}: a pass, or the reason the chat request failed. */
export type ModelProbeReply =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string }

/**
 * Build the chat-completions URL for a provider's API base URL.
 * @param baseUrl - the API base URL as the user typed it (may end in `/` or already name the endpoint).
 * @returns the chat-completions URL to POST the probe to.
 */
export function probeEndpointFor(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '')
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`
}
