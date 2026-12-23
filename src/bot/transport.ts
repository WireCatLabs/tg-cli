import { CliError, type CliErrorDetails, isCliError } from "@wirecat/cli-base"
import { apiJson, apiPlainJson, currentAttempt, type EventSink, parseApiJson, providerRequest } from "@wirecat/cli-core"
import { guardedFetch } from "../http.js"
import { DESKTOP } from "../identity.js"

const API = "https://api.telegram.org"
const DEFAULT_TIMEOUT_MS = 30_000
// hostFetch's own deadline stays behind the call's, so the call's timer is the one that fires and names the timeout.
const GUARD_MARGIN_MS = 5_000

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface BotTransportOptions {
  token: string
  baseUrl?: string
  fetch?: FetchLike
  timeoutMs?: number
  /** Ends the command's request in flight: the deadline, or Ctrl-C on a command that runs until told to. */
  signal?: AbortSignal
  events?: EventSink
}

/** Telegram's envelope: `ok` and `result`, or `ok: false` with why ([Making requests](https://core.telegram.org/bots/api#making-requests)). */
interface Answer {
  ok?: boolean
  result?: unknown
  error_code?: number
  description?: string
  parameters?: { retry_after?: number; migrate_to_chat_id?: number }
}

/**
 * Telegram's Bot API, method by method.
 *
 * ⚠ **The token is part of every address** — `/bot<token>/<method>` — so the address never leaves
 * this class: not in an error, not in a trace line, and never by passing on a failed request's own
 * error, whose text may hold it. A failure keeps the method and Telegram's code, never Telegram's words.
 */
export class TelegramBotTransport {
  readonly #token: string
  readonly #baseUrl: string
  readonly #fetch: FetchLike | undefined
  readonly #timeoutMs: number
  readonly #signal: AbortSignal | undefined
  readonly #events: EventSink | undefined
  /** The bot's own id: the part of its token before the colon. */
  readonly botId: string | undefined

  constructor(options: BotTransportOptions) {
    this.botId = /^(\d+):/.exec(options.token)?.[1]
    this.#token = options.token
    this.#baseUrl = options.baseUrl ?? API
    this.#fetch = options.fetch
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#signal = options.signal
    this.#events = options.events
  }

  /**
   * `reads: false` for a write, so a write that got no answer is `outcome_unknown`, never retried by
   * anyone. `file` goes up in the same request, as multipart: Telegram has no upload step of its own.
   * `timeoutMs` replaces the transport's for one call — a long poll waits longer than any other request.
   */
  async call(method: string, params: Record<string, unknown> = {}, options: CallOptions = {}): Promise<unknown> {
    const timeoutMs = options.timeoutMs ?? this.#timeoutMs
    // Not AbortSignal.timeout: its timer lives until the deadline and holds the run's whole async context, so every
    // finished command stayed in memory for 30 s; bot-api.test.ts ran out of heap on macOS (2026-11-05).
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new DOMException(`${method} timed out`, "TimeoutError")), timeoutMs)
    timer.unref()
    try {
      return await this.#send(method, params, { ...options, timeoutMs }, deadline.signal)
    } finally {
      clearTimeout(timer)
    }
  }

  async #send(
    method: string,
    params: Record<string, unknown>,
    { reads = true, file, files = [], body, secrets = [], timeoutMs = this.#timeoutMs }: CallOptions,
    deadline: AbortSignal,
  ): Promise<unknown> {
    // The token is the first segment of the real path; `:token` is how cli-core writes it in a run.
    const end = providerRequest(method, this.#events ?? (() => {}), {
      method: "POST",
      endpointTemplate: `/:token/${method}`,
      transport: "http",
      // A rate-limit retry is made above the transport (cli-core's `patiently`), which names the attempt itself.
      ...(currentAttempt() ? {} : { attempt: 1 }),
    })
    const signals = [deadline, ...(this.#signal ? [this.#signal] : [])]
    let response: Response
    try {
      const send = guardedFetch(DESKTOP.hosts, this.#fetch, timeoutMs + GUARD_MARGIN_MS)
      response = await send(`${this.#baseUrl}/bot${this.#token}/${method}`, {
        method: "POST",
        ...(file || files.length
          ? {
              headers: { Accept: "application/json" },
              body: multipart(
                body === undefined ? params : (parseApiJson(body) as Record<string, unknown>),
                file ? [file, ...files] : files,
              ),
            }
          : {
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: body ?? apiJson(params),
            }),
        signal: AbortSignal.any(signals),
      })
    } catch (error) {
      const failure = this.#unanswered(method, error, reads, timeoutMs, deadline)
      end({ errorCode: failure.code })
      throw failure
    }

    let text: string
    try {
      text = await response.text()
    } catch (error) {
      const failure = this.#unanswered(method, error, reads, timeoutMs, deadline)
      end({ status: response.status, errorCode: failure.code })
      throw failure
    }
    const answered = { status: response.status, bytes: Buffer.byteLength(text) }
    let answer: Answer
    try {
      answer = apiPlainJson(parseApiJson(text)) as Answer
    } catch {
      // A gateway's 502 or 504 is an HTML page, and a write behind it may have gone through.
      const failure =
        response.status >= 500
          ? this.#refused(method, refusalOf(method, {}, response.status), reads)
          : unreadable(method, response.status, reads)
      end({ ...answered, errorCode: failure.code })
      throw failure
    }
    if (answer?.ok === true && answer.result !== undefined) {
      end(answered)
      return answer.result
    }
    if (response.ok && answer?.ok !== false) {
      const failure = unreadable(method, response.status, reads)
      end({ ...answered, errorCode: failure.code })
      throw failure
    }
    const secretValues = [this.#token, ...secrets]
    if (answer?.description) {
      for (const secret of secretValues)
        if (secret) answer.description = answer.description.split(secret).join("[redacted]")
      answer.description = answer.description.replace(/\b\d+:[A-Za-z0-9_-]{20,}\b/g, "[redacted]")
    }
    const refusal = this.#refused(method, refusalOf(method, answer ?? {}, response.status), reads)
    end({ ...answered, errorCode: refusal.code })
    throw refusal
  }

  /** A server failure may come after a write was made; only a refusal says it was not (WC-LIFE-9). */
  #refused(method: string, refusal: CliError, reads: boolean): CliError {
    if (reads || refusal.code !== "provider_unavailable") return refusal
    return new CliError(
      "outcome_unknown",
      `Telegram failed on ${method}; it may or may not have carried it out — check before repeating it`,
      { ...refusal.details, retryable: false },
    )
  }

  #unanswered(method: string, error: unknown, reads: boolean, timeoutMs: number, deadline: AbortSignal): CliError {
    // A proxy that refused, or was not there, never passed the request on — not an unknown outcome; nor did a host
    // hostFetch refused.
    if (isCliError(error) && (error.details.proxy !== undefined || error.details.sent === false)) return error
    // A cut write may have reached Telegram, and a caller told "cancelled" would send it again (WC-LIFE-9).
    if (!reads) {
      return new CliError(
        "outcome_unknown",
        `${method} got no answer; Telegram may or may not have carried it out — check before repeating it`,
        { operation: method, retryable: false },
      )
    }
    if (this.#signal?.aborted && (this.#signal.reason as { name?: string })?.name !== "TimeoutError") {
      return new CliError("cancelled", `${method} was cancelled`, { operation: method })
    }
    // hostFetch reports the call's own deadline as `cancelled`: the deadline is what says it was a timeout.
    const timedOut = deadline.aborted || (error as { name?: string })?.name === "TimeoutError"
    return new CliError(
      timedOut ? "timeout" : "network_error",
      timedOut ? `${method} got no answer within ${timeoutMs} ms` : `${method} could not reach Telegram`,
      { operation: method, retryable: true },
    )
  }
}

/** Not Telegram's envelope. In a 2xx it says neither that a write was made nor that it was refused (WC-LIFE-9). */
export const unreadable = (method: string, status: number, reads: boolean): CliError =>
  reads || status >= 300
    ? new CliError("invalid_response", `Telegram answered ${method} with something that is not its JSON`, {
        operation: method,
        status,
      })
    : new CliError(
        "outcome_unknown",
        `Telegram's answer to ${method} cannot be read; it may or may not have carried it out — check before repeating it`,
        { operation: method, status, retryable: false },
      )

interface CallOptions {
  reads?: boolean
  file?: OutgoingFile
  files?: readonly OutgoingFile[]
  body?: string
  secrets?: readonly string[]
  timeoutMs?: number
}

/** A file sent with a method — `photo` for sendPhoto, `document`, `voice`. */
export interface OutgoingFile {
  field: string
  name: string
  blob: Blob
}

/** A field that is not a string goes as JSON, as Telegram reads `reply_parameters` and `caption_entities` from a form. */
const multipart = (params: Record<string, unknown>, files: readonly OutgoingFile[]): FormData => {
  const form = new FormData()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) form.append(name, typeof value === "string" ? value : apiJson(value))
  }
  for (const file of files) form.append(file.field, file.blob, file.name)
  return form
}

/**
 * The message is ours, keyed by Telegram's code and its documented `parameters`: Telegram's `description` may quote
 * a chat title or a user's text, so it never reaches a message (WC-SECR-6). A token Telegram cannot parse answers
 * 404, a revoked one 401; the methods called are this code's own.
 */
const refusalOf = (method: string, answer: Answer, status: number): CliError => {
  const details: CliErrorDetails = { operation: method, status }
  const retryAfter = answer.parameters?.retry_after
  if (retryAfter !== undefined) {
    return new CliError("rate_limited", `Telegram asks to wait ${retryAfter} s before ${method}`, {
      ...details,
      retry_after_ms: retryAfter * 1000,
      retryable: true,
    })
  }
  const migrated = answer.parameters?.migrate_to_chat_id
  if (migrated !== undefined) {
    return new CliError("not_found", `this group became a supergroup with id ${migrated} — use that id from now on`, {
      ...details,
      migrated_chat_id: String(migrated),
    })
  }
  const refused = answer.error_code ?? status
  if (refused === 401 || refused === 404)
    return new CliError("authentication_error", "Telegram did not accept this bot token", details)
  if (refused === 403) {
    return new CliError(
      "permission_error",
      `Telegram does not let this bot ${method} there — it may be blocked, not in the chat, or without the right`,
      details,
    )
  }
  if (refused >= 500) return new CliError("provider_unavailable", `Telegram failed on ${method} (${refused})`, details)
  if (refused === 400) {
    return new CliError(
      "validation_error",
      `Telegram refused ${method} (400): a chat, message or value in it is wrong, or the bot cannot see it`,
      details,
    )
  }
  return new CliError("provider_error", `Telegram refused ${method} (${refused})`, details)
}
