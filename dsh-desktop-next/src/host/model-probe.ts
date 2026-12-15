/** Authenticated Host HTTP route that proves a typed provider actually serves a chat request. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { MODEL_PROBE_ROUTE, probeEndpointFor, type ModelProbeReply } from '../model-probe.ts'

const NO_STORE = { 'cache-control': 'no-store' } as const
const PROBE_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 256 * 1024
const PROBE_MAX_TOKENS = 8

function jsonReply(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: NO_STORE })
}

/** Read the assistant text a chat-completions reply carried, or the endpoint's own error message. */
function readChatReply(body: unknown): { text?: string; error?: string } {
  if (typeof body !== 'object' || body === null) return { error: '端点返回了无法解析的响应' }
  const record = body as { choices?: unknown; error?: unknown }
  const error = record.error
  if (error !== undefined) {
    if (typeof error === 'string' && error) return { error }
    if (typeof error === 'object' && error !== null) {
      const message = (error as { message?: unknown }).message
      if (typeof message === 'string' && message) return { error: message }
    }
    return { error: '端点拒绝了该请求' }
  }
  const choices = record.choices
  if (!Array.isArray(choices) || choices.length === 0) return { error: '端点未返回任何回复' }
  const first = choices[0] as { message?: { content?: unknown }; text?: unknown } | undefined
  const content = first?.message?.content
  if (typeof content === 'string') return { text: content }
  if (typeof first?.text === 'string') return { text: first.text }
  return { text: '' }
}

/**
 * Ask the endpoint a real chat-completions request and report whether it answered.
 * The request is minimal: one user message and a tiny output cap, so a pass
 * costs next to nothing yet proves the key, base URL and model actually work.
 */
async function probeChat(baseURL: string, apiKey: string, model: string): Promise<ModelProbeReply> {
  const url = probeEndpointFor(baseURL)
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, PROBE_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: PROBE_MAX_TOKENS,
        stream: false,
      }),
      signal: controller.signal,
    })
  } catch (cause) {
    clearTimeout(timer)
    if (controller.signal.aborted) return { ok: false, error: `请求超时（${String(PROBE_TIMEOUT_MS)} 毫秒）` }
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
  try {
    if (!response.ok) {
      let detail = ''
      try {
        const text = await response.text()
        if (text.length <= MAX_RESPONSE_BYTES) {
          const parsed: unknown = JSON.parse(text)
          detail = readChatReply(parsed).error ?? ''
        }
      } catch {
        // The error body is optional diagnostics; the status alone decides a refusal.
      }
      const suffix = detail ? `：${detail}` : ''
      return { ok: false, error: `端点返回 HTTP ${String(response.status)}${suffix}` }
    }
    const text = await response.text()
    if (text.length > MAX_RESPONSE_BYTES) return { ok: false, error: '端点响应过大' }
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return { ok: false, error: '端点未返回 JSON' }
    }
    const { error } = readChatReply(body)
    if (error !== undefined) return { ok: false, error }
    return { ok: true }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  } finally {
    clearTimeout(timer)
  }
}

function readProbeRequest(body: unknown): { baseURL: string; apiKey: string; model: string } | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const candidate = body as { baseURL?: unknown; apiKey?: unknown; model?: unknown }
  if (typeof candidate.baseURL !== 'string' || candidate.baseURL.trim() === '') return undefined
  if (typeof candidate.apiKey !== 'string' || candidate.apiKey.trim() === '') return undefined
  if (typeof candidate.model !== 'string' || candidate.model.trim() === '') return undefined
  return { baseURL: candidate.baseURL.trim(), apiKey: candidate.apiKey.trim(), model: candidate.model.trim() }
}

/**
 * Mount the model-gate chat probe route on `ctx.connection.fetch`.
 * @param ctx - Host context; the route exists while the connection does.
 */
export function installModelProbe(ctx: Context): void {
  ctx.inject(['connection'], (connCtx) => {
    connCtx.connection.fetch.register({
      path: MODEL_PROBE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        let body: unknown
        try {
          body = await request.json()
        } catch {
          return jsonReply({ ok: false, error: 'Invalid JSON body' } satisfies ModelProbeReply, 400)
        }
        const parsed = readProbeRequest(body)
        if (parsed === undefined) {
          return jsonReply({ ok: false, error: 'baseURL, apiKey and model are required' } satisfies ModelProbeReply, 400)
        }
        const reply = await probeChat(parsed.baseURL, parsed.apiKey, parsed.model)
        return jsonReply(reply)
      },
    })
  })
}
