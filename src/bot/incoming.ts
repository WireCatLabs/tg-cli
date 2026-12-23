import type { Attachment } from "@wirecat/cli-core"
import type * as Api from "./generated/types.js"
import type { TgMessage } from "./map.js"

/** The fields that say whose message it is, where and how it was sent. Any other names what the message holds. */
const ABOUT = new Set<string>([
  "message_id",
  "message_thread_id",
  "direct_messages_topic",
  "from",
  "sender_chat",
  "sender_boost_count",
  "sender_business_bot",
  "sender_tag",
  "receiver_user",
  "ephemeral_message_id",
  "date",
  "guest_query_id",
  "business_connection_id",
  "chat",
  "forward_origin",
  "is_topic_message",
  "is_automatic_forward",
  "reply_to_message",
  "external_reply",
  "quote",
  "reply_to_story",
  "reply_to_checklist_task_id",
  "reply_to_poll_option_id",
  "via_bot",
  "guest_bot_caller_user",
  "guest_bot_caller_chat",
  "edit_date",
  "has_protected_content",
  "is_from_offline",
  "is_paid_post",
  "media_group_id",
  "author_signature",
  "paid_star_count",
  "text",
  "entities",
  "link_preview_options",
  "suggested_post_info",
  "effect_id",
  "caption",
  "caption_entities",
  "show_caption_above_media",
  "has_media_spoiler",
  "reply_markup",
] satisfies (keyof Api.Message)[])

const joined = (parts: readonly (string | undefined)[], separator: string) => parts.filter(Boolean).join(separator)

const fullName = ({ first_name, last_name }: { first_name?: string; last_name?: string }) =>
  joined([first_name, last_name], " ")

/** The other numbers, emails and the company of a card; its attachment holds one number. */
const vcardLines = ({ vcard = "", phone_number }: Api.Contact): string[] => {
  const digits = (value: string) => value.replace(/\D/g, "")
  return [...vcard.matchAll(/^(?:[\w-]+\.)?(TEL|EMAIL|ORG)\b[^:\r\n]*:(?:tel:)?(.+)$/gim)]
    .map(([, field, value = ""]) => ({ field, value: value.trim() }))
    .filter(({ field, value }) => field?.toUpperCase() !== "TEL" || digits(value) !== digits(phone_number))
    .map(({ value }) => value)
}

const RICH_LINES = ["blocks", "items", "cells"]
const RICH_TEXT = ["label", "summary", "text", "expression", "alternative_text", "caption", "credit"]

/** The words of a rich message, one block a line; its formatting is not kept. */
const richText = (rich: unknown): string => {
  if (typeof rich === "string") return rich
  if (Array.isArray(rich)) return rich.map(richText).join("")
  if (typeof rich !== "object" || rich === null) return ""
  const fields = rich as Record<string, unknown>
  return joined(
    [
      joined(
        RICH_TEXT.map((name) => richText(fields[name])),
        " ",
      ),
      ...RICH_LINES.flatMap((name) => (Array.isArray(fields[name]) ? fields[name].map(richText) : [])),
    ],
    "\n",
  )
}

/** What each kind without a text or a caption of its own says. */
const said = (message: TgMessage): string => {
  const { venue, contact, dice, game, invoice, checklist, web_app_data, rich_message } = message
  if (rich_message) return richText(rich_message)
  if (venue) return joined([venue.title, venue.address], ", ")
  if (contact) return joined([fullName(contact), contact.phone_number, ...vcardLines(contact)], ", ")
  if (dice) return `${dice.emoji} ${dice.value}`
  if (game) return joined([game.title, game.text ?? game.description], "\n")
  if (invoice) return joined([invoice.title, invoice.description], "\n")
  if (checklist)
    return joined(
      [checklist.title, ...checklist.tasks.map((task) => `${task.completion_date ? "[x]" : "[ ]"} ${task.text}`)],
      "\n",
    )
  if (web_app_data) return joined([web_app_data.button_text, web_app_data.data], "\n")
  return ""
}

/** The message's words. With none and no attachment, the kind in brackets: an empty message would hide a loss. */
export const textOf = (message: TgMessage): string => {
  const text = message.text || message.caption || said(message)
  if (text || attachmentsOf(message).length > 0) return text
  return `[${Object.keys(message).find((field) => !ABOUT.has(field)) ?? "unknown"}]`
}

const contactOf = (contact: Api.Contact): Attachment => {
  const { phone_number: phone, first_name: firstName, last_name: lastName, user_id: userId } = contact
  const name = fullName(contact)
  return {
    kind: "contact",
    ...(name ? { name } : {}),
    contact: {
      name,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(phone ? { phone } : {}),
      ...(userId === undefined ? {} : { userId: String(userId) }),
    },
  }
}

const placeOf = ({ latitude, longitude }: Api.Location, title?: string): Attachment => ({
  kind: "location",
  url: `geo:${latitude},${longitude}`,
  ...(title ? { title } : {}),
})

/**
 * A file by Telegram's `file_id` only. ⚠ Never a download address: Telegram's has the bot token in
 * it, and an `Attachment.url` would put the token into the store and into command output.
 */
const filesOf = (message: TgMessage): Attachment[] =>
  (
    [
      ["photo", message.photo?.at(-1)],
      // Telegram sends an animation as a document too.
      ["file", message.animation ? undefined : message.document],
      ["voice", message.voice],
      ["video", message.video ?? message.animation],
      ["video_note", message.video_note],
      ["audio", message.audio],
      ["sticker", message.sticker],
    ] as const
  ).flatMap(([kind, file]) => {
    if (!file) return []
    const attachment: Attachment = { kind, providerRef: { fileId: file.file_id } }
    if (file.emoji) attachment.title = file.emoji
    if (file.file_name) attachment.name = file.file_name
    if (file.file_size !== undefined) attachment.size = file.file_size
    if (file.mime_type) attachment.mime = file.mime_type
    if (file.duration !== undefined) attachment.duration = file.duration
    return [attachment]
  })

const storyOf = ({ chat, id }: Api.Story): Attachment => ({
  kind: "story",
  ...(chat.username ? { url: `https://t.me/${chat.username}/s/${id}` } : {}),
})

/** The files and shared things of a message, in the words the personal account has for them. */
export const attachmentsOf = (message: TgMessage): Attachment[] => {
  const { venue, location, contact, poll, story, dice, game, invoice, checklist, paid_media } = message
  return [
    ...filesOf(message),
    // Telegram sends a venue as a location too.
    ...(venue
      ? [placeOf(venue.location, joined([venue.title, venue.address], ", "))]
      : location
        ? [placeOf(location)]
        : []),
    ...(contact ? [contactOf(contact)] : []),
    ...(poll ? [{ kind: "poll", title: poll.question }] : []),
    ...(story ? [storyOf(story)] : []),
    ...(dice ? [{ kind: "dice" }] : []),
    ...(game ? [{ kind: "game", title: game.title }] : []),
    ...(invoice ? [{ kind: "invoice", title: invoice.title }] : []),
    ...(checklist ? [{ kind: "todo", title: checklist.title }] : []),
    ...(paid_media ? [{ kind: "paid" }] : []),
  ]
}

/** Enough of a poll to read it in the history, as the personal account keeps one. */
export const pollOf = ({ poll }: TgMessage) =>
  poll && {
    question: poll.question,
    voters: poll.total_voter_count,
    answers: poll.options.map(({ text, voter_count }) => ({ text, voters: voter_count })),
  }
