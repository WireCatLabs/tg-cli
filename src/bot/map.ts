import { CliError } from "@wirecat/cli-base"
import type {
  AdminRight,
  BotChatAdmin,
  BotEvent,
  Chat,
  ChatKind,
  Markup,
  Message,
  QuotedMessage,
  TextSpan,
} from "@wirecat/cli-core"
import type * as Api from "./generated/types.js"
import { attachmentsOf, pollOf, textOf } from "./incoming.js"

/** Telegram's [User](https://core.telegram.org/bots/api#user), the fields read here. */
export interface User {
  id: number
  is_bot?: boolean
  first_name: string
  last_name?: string
  username?: string
}

/** Telegram's [Chat](https://core.telegram.org/bots/api#chat) and the parts of ChatFullInfo read here. */
export interface TgChat {
  id: number
  type: "private" | "group" | "supergroup" | "channel"
  title?: string
  first_name?: string
  last_name?: string
  username?: string
}

interface FileRef {
  file_id: string
  file_size?: number
  file_name?: string
  mime_type?: string
  duration?: number
  /** A sticker's. */
  emoji?: string
}

/** Telegram's [MessageOrigin](https://core.telegram.org/bots/api#messageorigin). */
type TgOrigin = { date: number } & (
  | { type: "user"; sender_user: User }
  | { type: "hidden_user"; sender_user_name: string }
  | { type: "chat"; sender_chat: TgChat }
  | { type: "channel"; chat: TgChat; message_id: number }
)

type ShownKinds =
  | "location"
  | "venue"
  | "contact"
  | "poll"
  | "story"
  | "dice"
  | "game"
  | "invoice"
  | "checklist"
  | "paid_media"
  | "web_app_data"
  | "rich_message"

/** Telegram's [Message](https://core.telegram.org/bots/api#message), the fields read here. */
export interface TgMessage extends Pick<Api.Message, ShownKinds> {
  message_id: number
  message_thread_id?: number
  is_topic_message?: boolean
  chat: TgChat
  from?: User
  sender_chat?: TgChat
  forward_origin?: TgOrigin
  is_automatic_forward?: boolean
  date: number
  edit_date?: number
  text?: string
  caption?: string
  reply_to_message?: TgMessage
  photo?: FileRef[]
  document?: FileRef
  voice?: FileRef
  video?: FileRef
  audio?: FileRef
  video_note?: FileRef
  animation?: FileRef
  sticker?: FileRef
}

const KINDS: Record<TgChat["type"], ChatKind> = {
  private: "dialog",
  group: "group",
  supergroup: "group",
  channel: "channel",
}

const ENTITY: Record<Markup["type"], string> = { bold: "bold", italic: "italic", strike: "strikethrough", code: "code" }

const nameOf = (person: { first_name?: string; last_name?: string } | undefined): string | null =>
  person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || null : null

const titleOf = (chat: TgChat): string | null => chat.title ?? nameOf(chat)

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString()

/** Who wrote it. With `sender_chat` set, Telegram puts a stand-in user into `from`. */
const senderOf = ({ from, sender_chat: chat }: TgMessage) => ({
  senderId: chat ? String(chat.id) : from ? String(from.id) : null,
  senderName: chat ? titleOf(chat) : nameOf(from),
})

const wroteIt = ({ from, sender_chat }: TgMessage, selfId: string | undefined): boolean | null =>
  selfId === undefined || !from || sender_chat ? null : String(from.id) === selfId

const quoted = (message: TgMessage, selfId: string | undefined): QuotedMessage => ({
  id: String(message.message_id),
  ...senderOf(message),
  timestamp: iso(message.date),
  text: textOf(message),
  attachments: attachmentsOf(message),
  outgoing: wroteIt(message, selfId),
})

const originOf = (origin: TgOrigin): Pick<QuotedMessage, "id" | "senderId" | "senderName"> => {
  switch (origin.type) {
    case "user":
      return { id: "", senderId: String(origin.sender_user.id), senderName: nameOf(origin.sender_user) }
    case "chat":
      return { id: "", senderId: String(origin.sender_chat.id), senderName: titleOf(origin.sender_chat) }
    case "channel":
      return { id: String(origin.message_id), senderId: String(origin.chat.id), senderName: titleOf(origin.chat) }
    default:
      return { id: "", senderId: null, senderName: origin.sender_user_name || null }
  }
}

/** A forward's text is the message's own; a second copy would print twice. */
const forwardOf = (origin: TgOrigin): QuotedMessage => ({
  ...originOf(origin),
  timestamp: iso(origin.date),
  text: "",
  attachments: [],
  outgoing: null,
})

/** `selfId` is the bot's own id, when known, so `outgoing` says whether the bot wrote it. */
export const toMessage = (message: TgMessage, selfId?: string): Message => {
  const { message_thread_id: thread, forward_origin: origin } = message
  // A message in a topic that answers nobody still comes as a reply to the message that made the topic.
  const reply =
    message.is_topic_message && message.reply_to_message?.message_id === thread ? undefined : message.reply_to_message
  const poll = pollOf(message)
  return {
    id: String(message.message_id),
    chatId: String(message.chat.id),
    ...senderOf(message),
    ...(message.sender_chat ? { senderIsChat: true } : {}),
    timestamp: iso(message.date),
    editedAt: message.edit_date === undefined ? null : iso(message.edit_date),
    text: textOf(message),
    outgoing: wroteIt(message, selfId),
    attachments: attachmentsOf(message),
    replyTo: reply ? quoted(reply, selfId) : null,
    ...(reply ? { replyToId: String(reply.message_id) } : {}),
    // A channel's post in its discussion group is that channel's own message: a rule against forwards must not take it.
    forwardedFrom: origin && !message.is_automatic_forward ? forwardOf(origin) : null,
    ...(message.is_topic_message && thread !== undefined ? { threadId: String(thread) } : {}),
    reactions: null,
    ...(poll ? { providerMetadata: { poll } } : {}),
  }
}

/**
 * A message the bot wrote. Sent as a chat, it still names the bot: cli-core takes the sender of a sent message for the
 * bot's own id.
 */
export const toWritten = ({ sender_chat: _, ...message }: TgMessage, selfId: string | undefined): Message =>
  toMessage(message, selfId)

export const isMessage = (value: unknown): value is TgMessage => {
  const { message_id, chat } = (value ?? {}) as Partial<TgMessage>
  return typeof message_id === "number" && typeof chat === "object"
}

export const toChat = (chat: TgChat): Chat => ({
  id: String(chat.id),
  title: titleOf(chat),
  kind: KINDS[chat.type] ?? "unknown",
  unreadCount: null,
  lastMessageAt: null,
  participantsCount: null,
  providerMetadata: { type: chat.type, username: chat.username || null },
})

/** Markup is in UTF-16 positions, which is what Telegram's [entities](https://core.telegram.org/bots/api#messageentity) count. */
export const entitiesOf = (markup: readonly (Markup | TextSpan)[]) =>
  markup.map((span) => {
    const base = { offset: span.from, length: span.length }
    switch (span.type) {
      case "bold":
      case "italic":
      case "strike":
      case "code":
        return { type: ENTITY[span.type], ...base }
      case "underline":
      case "spoiler":
      case "blockquote":
        return { type: span.type, ...base }
      case "pre":
        return { type: "pre", ...base, language: span.language ?? "" }
      case "link":
        return { type: "text_link", ...base, url: span.url }
      default:
        throw new CliError("validation_error", "Telegram does not support this formatting span")
    }
  })

/**
 * The shared admin rights in [promoteChatMember](https://core.telegram.org/bots/api#promotechatmember)'s
 * words, as tg's personal account maps them. Telegram has no right to read: an admin always reads.
 */
export const ADMIN_RIGHT_FIELDS = {
  members: "can_restrict_members",
  admins: "can_promote_members",
  info: "can_change_info",
  pin: "can_pin_messages",
  link: "can_invite_users",
  post: "can_post_messages",
  edit: "can_edit_messages",
  delete: "can_delete_messages",
} as const satisfies Partial<Record<AdminRight, string>>

export const BOT_ADMIN_RIGHTS = Object.keys(ADMIN_RIGHT_FIELDS) as (keyof typeof ADMIN_RIGHT_FIELDS)[]

/** Every right promoteChatMember takes; all of them false demotes. */
export const PROMOTE_FIELDS = [
  "is_anonymous",
  "can_manage_chat",
  "can_delete_messages",
  "can_manage_video_chats",
  "can_restrict_members",
  "can_promote_members",
  "can_change_info",
  "can_invite_users",
  "can_post_stories",
  "can_edit_stories",
  "can_delete_stories",
  "can_post_messages",
  "can_edit_messages",
  "can_pin_messages",
  "can_manage_topics",
  "can_send_welcome_messages",
] as const

/** Telegram's [ChatMemberOwner](https://core.telegram.org/bots/api#chatmemberowner) or ChatMemberAdministrator. */
export interface TgAdmin {
  status: "creator" | "administrator"
  user: User
  custom_title?: string
  [right: string]: unknown
}

export const toAdmin = ({ status, user, custom_title, ...rights }: TgAdmin): BotChatAdmin => ({
  id: String(user.id),
  name: nameOf(user),
  username: user.username ?? null,
  role: status === "creator" ? "owner" : "admin",
  rights: BOT_ADMIN_RIGHTS.filter((right) => status === "creator" || rights[ADMIN_RIGHT_FIELDS[right]] === true),
  title: custom_title ?? null,
})

/** Telegram's [ChatMember](https://core.telegram.org/bots/api#chatmember), the fields read here. */
interface TgChatMember {
  status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked"
  user: User
  is_member?: boolean
}

/** Telegram's [Update](https://core.telegram.org/bots/api#update), the kinds decoded here. */
export interface TgUpdate {
  update_id: number
  message?: TgMessage
  edited_message?: TgMessage
  channel_post?: TgMessage
  edited_channel_post?: TgMessage
  callback_query?: { id: string; from: User; message?: TgMessage; data?: string }
  chat_member?: { chat: TgChat; from: User; date: number; old_chat_member: TgChatMember; new_chat_member: TgChatMember }
  [kind: string]: unknown
}

/**
 * Asked for every time, because Telegram keeps the last list it was given (RISK-95): without
 * `chat_member`, nobody joining or leaving would ever arrive.
 */
export const UPDATE_TYPES = [
  "message",
  "edited_message",
  "channel_post",
  "edited_channel_post",
  "callback_query",
  "my_chat_member",
  "chat_member",
]

const inChat = ({ status, is_member }: TgChatMember) =>
  status === "creator" ||
  status === "administrator" ||
  status === "member" ||
  (status === "restricted" && is_member === true)

const personOf = (user: User) => ({ id: String(user.id), name: nameOf(user), username: user.username ?? null })

const kindOf = (update: TgUpdate) => Object.keys(update).find((key) => key !== "update_id") ?? "unknown"

/**
 * One update in the shared words, named by its `update_id` so `bot watch` skips a redelivery; a kind not
 * decoded here is `other`, under Telegram's own name.
 */
export const toEvent = (update: TgUpdate, selfId: string | undefined): BotEvent => ({
  ...decoded(update, selfId),
  update: { id: String(update.update_id), kind: kindOf(update) },
})

const decoded = (update: TgUpdate, selfId: string | undefined): BotEvent => {
  const created = update.message ?? update.channel_post
  if (created) return { event: "message", message: { ...toMessage(created, selfId), chatTitle: null } }
  const edited = update.edited_message ?? update.edited_channel_post
  if (edited) return { event: "edit", message: { ...toMessage(edited, selfId), chatTitle: null } }
  const press = update.callback_query
  if (press) {
    return {
      event: "callback",
      callbackId: press.id,
      chatId: press.message ? String(press.message.chat.id) : null,
      messageId: press.message ? String(press.message.message_id) : null,
      from: personOf(press.from),
      data: press.data ?? "",
    }
  }
  const change = update.chat_member
  if (change) {
    const was = inChat(change.old_chat_member)
    const is = inChat(change.new_chat_member)
    const person = change.new_chat_member.user
    const self = change.from.id === person.id
    if (was !== is) {
      return {
        event: is ? (self ? "joined" : "added") : self ? "left" : "removed",
        chatId: String(change.chat.id),
        person: personOf(person),
        at: iso(change.date),
      }
    }
  }
  const kind = kindOf(update)
  const chat = (update[kind] as { chat?: TgChat } | undefined)?.chat
  return { event: "other", type: kind, chatId: chat ? String(chat.id) : null }
}
