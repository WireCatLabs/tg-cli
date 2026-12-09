import { createReadStream, statSync } from "node:fs"
import { basename } from "node:path"
import { JSONParser, type ParsedElementInfo } from "@streamparser/json"
import { CliError } from "@wirecat/cli-base"
import type { Attachment, ChatKind, Message, QuotedMessage } from "@wirecat/cli-core"
import * as v from "valibot"
import { BOTFATHER, SERVICE_NOTIFICATIONS } from "./map.js"
import { getMarkedPeerId } from "./mtcute.js"

/**
 * Telegram Desktop's JSON export ("Export chat history" or "Export Telegram data", format JSON), as its writer
 * (tdesktop `export/output/export_output_json.cpp`) lays it out. Only the fields tg keeps are read.
 */

const id = v.union([v.number(), v.string()])
const textSchema = v.union([v.string(), v.array(v.union([v.string(), v.looseObject({ text: v.string() })]))])
const entity = v.looseObject({ type: v.string(), text: v.string(), user_id: v.optional(id) })

const exportedMessage = v.looseObject({
  id: v.number(),
  type: v.string(),
  date_unixtime: v.optional(v.string()),
  edited_unixtime: v.optional(v.string()),
  from: v.optional(v.nullable(v.string())),
  from_id: v.optional(v.string()),
  text: v.optional(textSchema),
  text_entities: v.optional(v.array(entity)),
  reply_to_message_id: v.optional(v.number()),
  forwarded_from: v.optional(v.nullable(v.string())),
  forwarded_from_id: v.optional(v.string()),
  photo: v.optional(v.string()),
  file: v.optional(v.string()),
  file_name: v.optional(v.string()),
  file_size: v.optional(v.number()),
  media_type: v.optional(v.string()),
  mime_type: v.optional(v.string()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  duration_seconds: v.optional(v.number()),
  contact_information: v.optional(
    v.looseObject({
      first_name: v.optional(v.string()),
      last_name: v.optional(v.string()),
      phone_number: v.optional(v.string()),
    }),
  ),
  location_information: v.optional(v.unknown()),
  poll: v.optional(
    v.looseObject({
      question: v.optional(textSchema),
      total_voters: v.optional(v.number()),
      answers: v.optional(v.array(v.looseObject({ text: v.optional(textSchema), voters: v.optional(v.number()) }))),
    }),
  ),
})
type ExportedMessage = v.InferOutput<typeof exportedMessage>

// A chat's fields before its messages; the messages are read one by one and never held as an array.
const exportedChat = v.looseObject({
  name: v.optional(v.nullable(v.string())),
  type: v.string(),
  id: v.number(),
})
type ExportedChat = v.InferOutput<typeof exportedChat>

const fullExport = v.looseObject({
  personal_information: v.optional(v.looseObject({ user_id: v.optional(id) })),
})

/** Why a chat or a message is not imported; each one is counted. */
export type SkipReason =
  | "chat_type_unknown"
  | "service_message"
  | "unsupported_message"
  | "rich_message"
  | "migrated_group_message"
  | "malformed_message"

export interface ImportedChat {
  id: string
  title: string | null
  kind: ChatKind
  /** Listed under `left_chats`: the account was no longer in it when the export was made. */
  left: boolean
  searchable?: false
  providerMetadata?: { isBot: true } | { peerKind: "service" }
  /** The newest of the messages that are imported, so the chat can be saved before them. */
  lastMessageAt: string | null
}

/** Up to `BATCH` messages of one chat, in the export's order; a chat with no messages comes once with none. */
export interface ExportBatch {
  chat: ImportedChat
  messages: Message[]
}

export interface DesktopExport {
  batches: AsyncGenerator<ExportBatch>
  /** Filled in as `batches` is read. */
  skipped: Partial<Record<SkipReason, number>>
}

const BATCH = 1000
const PROGRESS_MS = 10_000

type PeerType = "user" | "chat" | "channel"

// The marks a sync gives a bot's or a service account's dialog, so `kind:` tells their contacts from people.
const CHAT_TYPES: Record<
  string,
  { peer: PeerType; kind: ChatKind; providerMetadata?: ImportedChat["providerMetadata"] }
> = {
  personal_chat: { peer: "user", kind: "dialog" },
  bot_chat: { peer: "user", kind: "dialog", providerMetadata: { isBot: true } },
  saved_messages: { peer: "user", kind: "saved" },
  replies: { peer: "user", kind: "dialog", providerMetadata: { peerKind: "service" } },
  verification_codes: { peer: "user", kind: "dialog", providerMetadata: { peerKind: "service" } },
  private_group: { peer: "chat", kind: "group" },
  private_supergroup: { peer: "channel", kind: "group" },
  public_supergroup: { peer: "channel", kind: "group" },
  private_channel: { peer: "channel", kind: "channel" },
  public_channel: { peer: "channel", kind: "channel" },
}

/** The id tg stores a peer under: a user's own id, `-N` for a basic group, `-100N` for a supergroup or channel. */
export const storedPeerId = (bare: number, peer: PeerType): string => String(getMarkedPeerId(bare, peer))

/** `user123`, `chat123`, `channel123`: the export's sender, as the peer id a sync would save. */
const senderOf = (fromId: string | undefined): { id: string; isChat: boolean } | null => {
  const match = /^(user|chat|channel)(\d+)$/.exec(fromId ?? "")
  if (!match) return null
  const peer = match[1] as PeerType
  return { id: storedPeerId(Number(match[2]), peer), isChat: peer !== "user" }
}

const isoOf = (unixtime: string | undefined): string | null => {
  const seconds = Number(unixtime)
  return unixtime && Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null
}

// Parts of the message's text in order, so joined they give back the text Telegram holds, as a sync saves it.
const joined = (text: v.InferOutput<typeof textSchema> | undefined): string =>
  text === undefined
    ? ""
    : typeof text === "string"
      ? text
      : text.map((part) => (typeof part === "string" ? part : part.text)).join("")

const textOf = (message: ExportedMessage): string =>
  message.text_entities ? message.text_entities.map((part) => part.text).join("") : joined(message.text)

// A file the export left out is a note in brackets, never a path.
const pathOf = (value: string | undefined): string | undefined =>
  value === undefined || value.startsWith("(") ? undefined : value

// mtcute's media type names, which a sync saves as the attachment's kind.
const MEDIA_KINDS: Record<string, string> = {
  sticker: "sticker",
  video_message: "video_note",
  voice_message: "voice",
  animation: "video",
  video_file: "video",
  audio_file: "audio",
}

const contactOf = (contact: NonNullable<ExportedMessage["contact_information"]>): Attachment => {
  const firstName = contact.first_name || undefined
  const lastName = contact.last_name || undefined
  const phone = contact.phone_number || undefined
  const name = [firstName, lastName].filter(Boolean).join(" ")
  return {
    kind: "contact",
    ...(name ? { name } : {}),
    contact: {
      name,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(phone ? { phone } : {}),
    },
  }
}

const attachmentsOf = (message: ExportedMessage): Attachment[] => {
  if (message.contact_information) return [contactOf(message.contact_information)]
  if (message.poll) return [{ kind: "poll" }]
  if (message.location_information !== undefined) return [{ kind: "location" }]
  const file = pathOf(message.file)
  const photo = pathOf(message.photo)
  if (message.photo !== undefined) {
    const attachment: Attachment = { kind: "photo" }
    if (message.width !== undefined) attachment.width = message.width
    if (message.height !== undefined) attachment.height = message.height
    if (photo !== undefined) attachment.name = basename(photo)
    return [attachment]
  }
  if (message.file === undefined && message.file_name === undefined) return []
  const attachment: Attachment = { kind: MEDIA_KINDS[message.media_type ?? ""] ?? "document" }
  if (message.width !== undefined) attachment.width = message.width
  if (message.height !== undefined) attachment.height = message.height
  const name = message.file_name ?? (file === undefined ? undefined : basename(file))
  if (name !== undefined) attachment.name = name
  if (message.file_size !== undefined) attachment.size = message.file_size
  if (message.mime_type !== undefined) attachment.mime = message.mime_type
  if (message.duration_seconds !== undefined) attachment.duration = message.duration_seconds
  return [attachment]
}

const forwardOf = (message: ExportedMessage): QuotedMessage | null => {
  if (message.forwarded_from === undefined && message.forwarded_from_id === undefined) return null
  return {
    id: "",
    senderId: senderOf(message.forwarded_from_id)?.id ?? null,
    senderName: message.forwarded_from ?? null,
    timestamp: null,
    text: "",
    attachments: [],
    outgoing: null,
  }
}

const skipOf = (message: ExportedMessage): SkipReason | undefined => {
  if (message.type === "service") return "service_message"
  if (message.type !== "message") return "unsupported_message"
  // Messages of the basic group a supergroup was made from: the export shifts their ids below zero, and a sync keeps
  // them under the old group's id, which the export does not name.
  if (message.id <= 0) return "migrated_group_message"
  if ("rich_message" in message && message.text === undefined) return "rich_message"
  if (isoOf(message.date_unixtime) === null) return "malformed_message"
  return undefined
}

// The poll as a sync keeps it in the message's metadata, so a channel's history reads without a `polls show` each.
const metadataOf = (message: ExportedMessage, file: string | undefined) => {
  const poll = message.poll && {
    question: joined(message.poll.question),
    voters: message.poll.total_voters ?? null,
    answers: (message.poll.answers ?? []).map((answer) => ({
      text: joined(answer.text),
      voters: answer.voters ?? null,
    })),
  }
  if (file === undefined && !poll) return {}
  return { providerMetadata: { ...(file === undefined ? {} : { exportFile: file }), ...(poll ? { poll } : {}) } }
}

const toMessage = (chatId: string, owner: string | null, message: ExportedMessage): Message => {
  const sender = senderOf(message.from_id)
  const file = pathOf(message.file) ?? pathOf(message.photo)
  const mentions = [
    ...new Set(
      (message.text_entities ?? []).flatMap((part) =>
        part.type === "mention_name" && part.user_id !== undefined ? [String(part.user_id)] : [],
      ),
    ),
  ]
  return {
    id: String(message.id),
    chatId,
    senderId: sender?.id ?? null,
    senderName: message.from ?? null,
    ...(sender?.isChat ? { senderIsChat: true } : {}),
    timestamp: isoOf(message.date_unixtime) as string,
    editedAt: isoOf(message.edited_unixtime),
    text: textOf(message),
    outgoing: owner !== null && sender !== null && !sender.isChat && sender.id === owner,
    attachments: attachmentsOf(message),
    replyTo: null,
    ...(message.reply_to_message_id === undefined ? {} : { replyToId: String(message.reply_to_message_id) }),
    forwardedFrom: forwardOf(message),
    reactions: null,
    ...metadataOf(message, file),
    ...(mentions.length > 0 ? { mentions } : {}),
  }
}

const count = (skipped: DesktopExport["skipped"], reason: SkipReason) => {
  skipped[reason] = (skipped[reason] ?? 0) + 1
}

const refuse = (path: string, why: string) =>
  new CliError("validation_error", `${path} is not a Telegram Desktop JSON export: ${why}`)

/** Where a value sits in the export: one chat's export has its messages at the top, a full export under a list. */
type Found =
  | { at: "top"; key: string; value: unknown }
  | { at: "header"; chat: string; key: string; value: unknown }
  | { at: "message"; chat: string; value: unknown }

const SINGLE = "single"
const SECTIONS = new Set(["chats", "left_chats"])
// No container of a message is asked for: with keepStack off the parser drops every finished value unless a container
// around it is to be emitted, so memory holds one chunk's values, never the file (measured flat at ~90 MB RSS).
const PATHS = [
  "$.name",
  "$.type",
  "$.id",
  "$.personal_information",
  "$.messages.*",
  "$.*.list.*.name",
  "$.*.list.*.type",
  "$.*.list.*.id",
  "$.*.list.*.messages.*",
]

const foundOf = ({ key, value, stack }: ParsedElementInfo): Found | undefined => {
  if (stack.length === 1) return { at: "top", key: String(key), value }
  const section = String(stack[1]?.key)
  if (stack.length === 2 && section === "messages") return { at: "message", chat: SINGLE, value }
  // contacts.list, sessions.list and the like hold no chats.
  if (!SECTIONS.has(section) || stack[2]?.key !== "list") return undefined
  const chat = `${section}.${String(stack[3]?.key)}`
  if (stack.length === 4) return { at: "header", chat, key: String(key), value }
  if (stack.length === 5 && stack[4]?.key === "messages") return { at: "message", chat, value }
  return undefined
}

const megabytes = (bytes: number) => Math.round(bytes / 1024 / 1024)
const percent = (part: number, whole: number) => (whole === 0 ? 100 : Math.floor((part / whole) * 100))

/** The values of the export as they are read, a chunk at a time. A file that is no JSON or ends early throws. */
async function* valuesOf(path: string, size: number, progress: (read: number) => void): AsyncGenerator<Found> {
  const parser = new JSONParser({ paths: PATHS, keepStack: false })
  const found: Found[] = []
  let failure: Error | undefined
  parser.onValue = (info) => {
    const one = foundOf(info)
    if (one) found.push(one)
  }
  parser.onError = (error) => {
    failure ??= error
  }
  let read = 0
  let said = Date.now()
  for await (const chunk of createReadStream(path)) {
    parser.write(chunk as Buffer)
    // The parser's message quotes the file, which holds the owner's messages: only its byte offset is kept.
    if (failure) {
      const at = /absolute position "(\d+)"/.exec(failure.message)?.[1] ?? String(read)
      throw refuse(path, `it is not valid JSON (broken at byte ${at} of ${size})`)
    }
    read += (chunk as Buffer).length
    yield* found
    found.length = 0
    if (Date.now() - said >= PROGRESS_MS) {
      progress(read)
      said = Date.now()
    }
  }
  if (!parser.isEnded) parser.end()
  if (failure || !parser.isEnded)
    throw refuse(path, `it ends at byte ${read} before its JSON does — export it again, then import it`)
  yield* found
}

/** What the first pass learns of a chat from its messages. */
interface Seen {
  /** The `channelN` senders: the chat's own id may come after its messages in a file another tool wrote. */
  channels: Set<string>
  newest: string | null
}

interface ChatFacts {
  chat: ExportedChat
  left: boolean
  seen: Seen
}

const see = (seen: Seen, raw: unknown) => {
  const from = (raw as { from_id?: unknown } | null)?.from_id
  if (typeof from === "string" && from.startsWith("channel")) seen.channels.add(from)
  const parsed = v.safeParse(exportedMessage, raw)
  if (!parsed.success || skipOf(parsed.output)) return
  const at = isoOf(parsed.output.date_unixtime)
  if (at && (!seen.newest || at > seen.newest)) seen.newest = at
}

/**
 * The first pass: checks the whole file and learns each chat's id and newest message, so the second pass can save a
 * chat before its first message and refuse nothing halfway. Answers the chats by where they sit in the file.
 */
const survey = async (path: string, size: number, owner: string, say: (read: number) => void) => {
  const top: Record<string, unknown> = {}
  const headers = new Map<string, Record<string, unknown>>()
  const seen = new Map<string, Seen>()
  const seenOf = (chat: string) => {
    let one = seen.get(chat)
    if (!one) {
      one = { channels: new Set(), newest: null }
      seen.set(chat, one)
    }
    return one
  }
  // A chat's place in the file, in the order the file has them.
  const listed = new Set<string>()
  for await (const found of valuesOf(path, size, say)) {
    if (found.at === "top") top[found.key] = found.value
    else if (found.at === "header") {
      listed.add(found.chat)
      const header = headers.get(found.chat) ?? {}
      header[found.key] = found.value
      headers.set(found.chat, header)
    } else {
      listed.add(found.chat)
      see(seenOf(found.chat), found.value)
    }
  }
  const chats = new Map<string, ChatFacts>()
  const single = v.safeParse(exportedChat, top)
  if (single.success) {
    chats.set(SINGLE, { chat: single.output, left: false, seen: seenOf(SINGLE) })
    return { single: true, chats }
  }
  listed.delete(SINGLE)
  const full = v.safeParse(fullExport, top)
  if (!full.success || (listed.size === 0 && top.personal_information === undefined))
    throw refuse(path, "it has neither a chat's messages nor chats.list — export as JSON, not HTML")
  const exporter = full.output.personal_information?.user_id
  if (exporter !== undefined && String(exporter) !== owner)
    throw new CliError(
      "validation_error",
      `${path} was exported by Telegram account ${exporter}, and this profile is account ${owner} — ` +
        "import it into the profile signed in to that account",
    )
  for (const key of listed) {
    const chat = v.safeParse(exportedChat, headers.get(key))
    if (!chat.success) throw refuse(path, `chat ${key.replace(".", " ")} has no type or id`)
    chats.set(key, { chat: chat.output, left: key.startsWith("left_chats."), seen: seenOf(key) })
  }
  return { single: false, chats }
}

/**
 * The chats and messages of a Telegram Desktop JSON export of any size, keyed as a sync keys them. The file is read
 * twice as a stream, so memory stays flat: first to check it, then a batch at a time. `owner` is the profile's
 * account: a full export made by another account is refused before any batch.
 */
export const readDesktopExport = async (
  path: string,
  owner: string,
  say: (line: string) => void = () => {},
): Promise<DesktopExport> => {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    throw new CliError("not_found", `no file at ${path}`)
  }
  const total = megabytes(size)
  const found = await survey(path, size, owner, (read) =>
    say(`checking ${path}: ${megabytes(read)} of ${total} MB (${percent(read, size)}%)`),
  )
  const isSingle = found.single
  // null: a chat of a type tg does not know, counted once and not imported.
  const chats = new Map<string, ImportedChat | null>()
  for (const [key, { chat, left, seen }] of found.chats) {
    const type = CHAT_TYPES[chat.type]
    if (!type) {
      chats.set(key, null)
      continue
    }
    // A channel's direct messages are written as a personal chat under the channel's own id.
    const channelDirect = type.peer === "user" && seen.channels.has(`channel${chat.id}`)
    const chatId = storedPeerId(chat.id, channelDirect ? "channel" : type.peer)
    if (type.kind === "saved" && chatId !== owner)
      throw new CliError(
        "validation_error",
        `this export's Saved Messages are account ${chatId}'s, and this profile is account ${owner} — ` +
          "import it into the profile signed in to that account",
      )
    chats.set(key, {
      id: chatId,
      title: type.kind === "saved" ? "Saved Messages" : (chat.name ?? null),
      kind: type.kind,
      left,
      ...(chat.id === BOTFATHER && type.peer === "user" ? { searchable: false as const } : {}),
      ...(chat.id === SERVICE_NOTIFICATIONS && type.peer === "user"
        ? { providerMetadata: { peerKind: "service" as const } }
        : type.providerMetadata
          ? { providerMetadata: type.providerMetadata }
          : {}),
      lastMessageAt: seen.newest,
    })
  }

  const skipped: DesktopExport["skipped"] = {}
  async function* batches(): AsyncGenerator<ExportBatch> {
    let read = 0
    let open: { key: string; chat: ImportedChat; messages: Message[]; sent: boolean } | undefined
    const begin = (key: string) => {
      const chat = chats.get(key)
      chats.delete(key)
      if (chat === null) count(skipped, "chat_type_unknown")
      open = chat ? { key, chat, messages: [], sent: false } : undefined
    }
    const finish = function* (): Generator<ExportBatch> {
      if (open && (open.messages.length > 0 || !open.sent)) yield { chat: open.chat, messages: open.messages }
      open = undefined
    }
    const values = valuesOf(path, size, (at) =>
      say(`importing ${path}: ${megabytes(at)} of ${total} MB (${percent(at, size)}%), ${read} messages read`),
    )
    for await (const value of values) {
      if (value.at === "top" || (value.chat === SINGLE) !== isSingle) continue
      // A file is read in order, so the next chat's first value ends the one before.
      if (open?.key !== value.chat && chats.has(value.chat)) {
        yield* finish()
        begin(value.chat)
      }
      if (value.at === "header") continue
      read++
      if (open?.key !== value.chat) continue
      const parsed = v.safeParse(exportedMessage, value.value)
      const reason = parsed.success ? skipOf(parsed.output) : "malformed_message"
      if (reason) count(skipped, reason)
      else if (parsed.success) open.messages.push(toMessage(open.chat.id, owner, parsed.output))
      if (open.messages.length >= BATCH) {
        yield { chat: open.chat, messages: open.messages }
        open.messages = []
        open.sent = true
      }
    }
    yield* finish()
    // One chat's export with no messages: nothing in the file named it again.
    for (const key of [...chats.keys()]) {
      begin(key)
      yield* finish()
    }
  }

  return { batches: batches(), skipped }
}
