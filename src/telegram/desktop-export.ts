import { readFileSync, statSync } from "node:fs"
import { basename } from "node:path"
import { CliError } from "@wirecat/cli-base"
import type { Attachment, ChatKind, Message, QuotedMessage } from "@wirecat/cli-core"
import * as v from "valibot"
import { BOTFATHER } from "./map.js"
import { getMarkedPeerId } from "./mtcute.js"

/**
 * Telegram Desktop's JSON export ("Export chat history" or "Export Telegram data", format JSON), as its writer
 * (tdesktop `export/output/export_output_json.cpp`) lays it out. Only the fields tg keeps are read.
 */

// JSON.parse needs the whole file as one string; past this an export takes several GB of memory to read.
export const MAX_EXPORT_BYTES = 256 * 1024 * 1024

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

const exportedChat = v.looseObject({
  name: v.optional(v.nullable(v.string())),
  type: v.string(),
  id: v.number(),
  messages: v.array(v.unknown()),
})
type ExportedChat = v.InferOutput<typeof exportedChat>

const chatList = v.looseObject({ list: v.array(exportedChat) })
const fullExport = v.looseObject({
  personal_information: v.optional(v.looseObject({ user_id: v.optional(id) })),
  chats: v.optional(chatList),
  left_chats: v.optional(chatList),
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
  messages: Message[]
}

export interface DesktopExport {
  chats: ImportedChat[]
  skipped: Partial<Record<SkipReason, number>>
}

type PeerType = "user" | "chat" | "channel"

const CHAT_TYPES: Record<string, { peer: PeerType; kind: ChatKind }> = {
  personal_chat: { peer: "user", kind: "dialog" },
  bot_chat: { peer: "user", kind: "dialog" },
  saved_messages: { peer: "user", kind: "saved" },
  replies: { peer: "user", kind: "dialog" },
  verification_codes: { peer: "user", kind: "dialog" },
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

const chatOf = (
  chat: ExportedChat,
  left: boolean,
  owner: string | null,
  skipped: DesktopExport["skipped"],
): ImportedChat | undefined => {
  const type = CHAT_TYPES[chat.type]
  if (!type) {
    count(skipped, "chat_type_unknown")
    return undefined
  }
  // A channel's direct messages are written as a personal chat under the channel's own id.
  const channelDirect =
    type.peer === "user" && chat.messages.some((one) => (one as { from_id?: unknown })?.from_id === `channel${chat.id}`)
  const chatId = storedPeerId(chat.id, channelDirect ? "channel" : type.peer)
  if (type.kind === "saved" && chatId !== owner)
    throw new CliError(
      "validation_error",
      `this export's Saved Messages are account ${chatId}'s, and this profile is account ${owner} — ` +
        "import it into the profile signed in to that account",
    )
  const messages: Message[] = []
  for (const raw of chat.messages) {
    const parsed = v.safeParse(exportedMessage, raw)
    if (!parsed.success) {
      count(skipped, "malformed_message")
      continue
    }
    const reason = skipOf(parsed.output)
    if (reason) count(skipped, reason)
    else messages.push(toMessage(chatId, owner, parsed.output))
  }
  const title = type.kind === "saved" ? "Saved Messages" : (chat.name ?? null)
  return {
    id: chatId,
    title,
    kind: type.kind,
    left,
    ...(chat.id === BOTFATHER && type.peer === "user" ? { searchable: false as const } : {}),
    messages,
  }
}

const refuse = (path: string, why: string) =>
  new CliError("validation_error", `${path} is not a Telegram Desktop JSON export: ${why}`)

/**
 * The chats and messages of a Telegram Desktop JSON export, keyed as a sync keys them. `owner` is the profile's
 * account: a full export made by another account is refused.
 */
export const readDesktopExport = (path: string, owner: string): DesktopExport => {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    throw new CliError("not_found", `no file at ${path}`)
  }
  if (size > MAX_EXPORT_BYTES)
    throw new CliError(
      "validation_error",
      `${path} is ${Math.ceil(size / 1024 / 1024)} MB; tg imports an export of up to ` +
        `${MAX_EXPORT_BYTES / 1024 / 1024} MB at once — in Telegram Desktop, export the large chats one at a time ` +
        "(the chat's menu → Export chat history) " +
        "or a shorter date range, and import each file",
    )
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    // The parser's message quotes the file, which holds the owner's messages.
    throw refuse(path, "it is not valid JSON")
  }
  const skipped: DesktopExport["skipped"] = {}
  const single = v.safeParse(exportedChat, raw)
  if (single.success) {
    const chat = chatOf(single.output, false, owner, skipped)
    return { chats: chat ? [chat] : [], skipped }
  }
  const full = v.safeParse(fullExport, raw)
  if (!full.success || (!full.output.chats && !full.output.left_chats))
    throw refuse(path, "it has neither a chat's messages nor chats.list — export as JSON, not HTML")
  const exporter = full.output.personal_information?.user_id
  if (exporter !== undefined && String(exporter) !== owner)
    throw new CliError(
      "validation_error",
      `${path} was exported by Telegram account ${exporter}, and this profile is account ${owner} — ` +
        "import it into the profile signed in to that account",
    )
  const chats = [
    ...(full.output.chats?.list ?? []).map((chat) => chatOf(chat, false, owner, skipped)),
    ...(full.output.left_chats?.list ?? []).map((chat) => chatOf(chat, true, owner, skipped)),
  ].filter((chat): chat is ImportedChat => chat !== undefined)
  return { chats, skipped }
}
