import { CliError } from "@wirecat/cli-base"
import { bareCheck, type CheckWords, type Message, type MessageHit, observedCounters } from "@wirecat/cli-core"
import { toCliError, withCause } from "./errors.js"
import { toMessage, toMessageHit } from "./map.js"
import {
  getMarkedPeerId,
  type InputPeerLike,
  Long,
  PeersIndex,
  type TelegramClient,
  Message as TgMessage,
  type tl,
} from "./mtcute.js"

/** The commands a message sends a person to; the command layer names them in its own words. */
export const CHECKS = [
  "account.devices.list",
  "bot.auth.set",
  "chats.folders.list",
  "chats.links.create",
  "chats.links.list",
  "chats.links.show",
  "chats.list",
  "chats.members.list",
  "chats.requests.list",
  "chats.send-as",
  "chats.show",
  "config.set",
  "doctor",
  "polls.show",
  "session.start",
  "topics.list",
] as const
export type Check = (typeof CHECKS)[number]

/** What may have happened, where to look, and what to weigh before a repeat. */
export interface Unanswered {
  what: string
  check: Check
  after?: string
}

export const unansweredText = ({ what, check, after }: Unanswered, words: CheckWords<Check>): string =>
  `${what}; check ${words(check)}${after === undefined ? "" : ` ${after}`}`

/** What the features beside the adapter share: one client, one way to name a chat, one way to fail. */
export interface Feature {
  client: TelegramClient
  login: string | undefined
  checks: CheckWords<Check>
  /** The logged-in user's id from the session, without a request; `null` before a login. */
  self: () => string | null
  inputOf: (reference: string) => Promise<InputPeerLike>
  call: <T>(work: () => Promise<T>) => Promise<T>
  /** A call that carries a `random_id`, so a retry repeats it. */
  send: <T>(work: () => Promise<T>) => Promise<T>
  /** A write with no id to repeat it by: no answer means it may have happened, and `what` says what to do. */
  write: <T>(what: string | Unanswered, work: () => Promise<T>) => Promise<T>
  unanswered: (error: unknown, what: string | Unanswered, details?: Record<string, unknown>) => unknown
}

export interface Sent {
  message: Message
  messages?: Message[]
  /** Telegram's `random_id` for this send, as a string. Repeat it with `--operation-id` after an unknown outcome. */
  sendId: string
}

export const repeatWith = (sendId: string, sendAs: string | undefined): string =>
  sendAs === undefined ? `--operation-id ${sendId}` : `--operation-id ${sendId} --send-as ${sendAs}`

export const retryDetails = (sendId: string, sendAs: string | undefined) => ({
  operation_id: sendId,
  ...(sendAs === undefined ? {} : { sendAs }),
})

/**
 * No answer, or Telegram's own server failure, is not a refusal: the write may have reached Telegram (WC-LIFE-9).
 * Anything else is left for `call` to map.
 */
export const unknownIfUnanswered = (error: unknown, what: string, details: Record<string, unknown> = {}): unknown => {
  const known = toCliError(error, bareCheck)
  if (known instanceof CliError && ["timeout", "network_error", "provider_unavailable"].includes(known.code)) {
    return withCause(
      new CliError("outcome_unknown", `no answer from Telegram — ${what}`, { ...details, reason: "write.unanswered" }),
      known,
    )
  }
  return error
}

/**
 * The steps of one change, in turn. Telegram has no undo: a step that fails after others took effect keeps its own
 * code and says what is done, so the change is not repeated whole. `lost` says what an unanswered write may have done.
 */
export const stepsOf = (feature: Feature) => {
  const done: string[] = []
  return async <T>(
    work: () => Promise<T>,
    {
      did,
      lost,
      ...details
    }: { did?: string | ((answer: T) => string); lost?: string | Unanswered; chat_id?: string } = {},
  ): Promise<T> => {
    try {
      const answer = await work()
      if (did !== undefined) done.push(typeof did === "string" ? did : did(answer))
      return answer
    } catch (error) {
      const known = toCliError(
        lost === undefined ? error : feature.unanswered(error, lost),
        feature.checks,
        feature.login,
      )
      if (done.length === 0) throw known
      const {
        code,
        message,
        details: own,
      } = known instanceof CliError ? known : new CliError("provider_error", "the next step failed")
      const { sent: _, ...kept } = own
      throw withCause(new CliError(code, `${done.join(", ")}, but ${message}`, { ...kept, ...details, done }), known)
    }
  }
}

/** `https://t.me/name`, `t.me/name` or `@name`, as the name alone. */
export const publicName = (link: string): string =>
  link
    .replace(/^(https?:\/\/)?(t\.me|telegram\.me)\//, "")
    .replace(/^@/, "")
    .replace(/[/?].*$/, "")

export const messageNumber = (id: string, rule = "`id<` takes a message id"): number => {
  if (!/^\d+$/.test(id)) throw new CliError("validation_error", `${rule}, got "${id}"`)
  return Number(id)
}

export const topicNumber = (id: string): number => {
  if (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647) {
    throw new CliError("validation_error", "--topic needs a positive Telegram topic id")
  }
  return Number(id)
}

export const parseSendId = (typed: string): Long => {
  if (!/^-?\d{1,20}$/.test(typed))
    throw new CliError("validation_error", "--operation-id is the number a failed send printed")
  return Long.fromString(typed)
}

/** The answer can carry other chats' new messages, so the copy is the one `random_id` names, in `chatId`. */
export const forwardedCopy = (updates: tl.TypeUpdates, randomId: Long, chatId: string): TgMessage | undefined => {
  if (updates._ !== "updates" && updates._ !== "updatesCombined") return undefined
  const mapped = updates.updates.find((one) => one._ === "updateMessageID" && one.randomId.eq(randomId))
  const id = mapped?._ === "updateMessageID" ? mapped.id : undefined
  for (const one of updates.updates) {
    if (one._ !== "updateNewMessage" && one._ !== "updateNewChannelMessage") continue
    if (one.message._ === "messageEmpty" || (id !== undefined && one.message.id !== id)) continue
    if (getMarkedPeerId(one.message.peerId) === Number(chatId))
      return new TgMessage(one.message, PeersIndex.from(updates))
  }
  return undefined
}

export const remoteMessage = (message: TgMessage): Message =>
  observedCounters(toMessage(message), new Date().toISOString(), ["views", "reactions", "comments"])

export const remoteHit = (message: TgMessage, source: "remote_fetch" | "remote_update"): MessageHit => ({
  ...toMessageHit(message),
  ...observedCounters(toMessage(message), new Date().toISOString(), ["views", "reactions", "comments"], source),
})
