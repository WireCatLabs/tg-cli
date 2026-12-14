import type { CacheDatabase } from "@wirecat/cli-core"
import { type ChatReference, linkReferences, mentionReferences, referenceKey } from "./links.js"

/** A chat the owner's own messages point at, counted; the messages themselves never leave the store. */
export interface OwnMention {
  reference: ChatReference | { telegramId: string; title?: string }
  /** How it was named: a t.me link, a bare `@name`, or a forward from it. */
  via: "link" | "mention" | "forward"
  mentions: number
  chats: number
  lastMentionedAt: string
  /** Mentions in a message that also names one of the topic's words. */
  topicHits: number
  /** Ids of the owner's chats it was named in, for the edges from them. */
  from: Set<string>
}

/** The owner's chats, by every name a candidate could carry, so a chat already joined is never offered. */
export interface Membership {
  usernames: Set<string>
  telegramIds: Set<string>
}

/** A bare `@name` is as often a person as a chat; one chat's mention alone, off the topic, is noise. */
const keepsMention = (found: OwnMention) => found.via !== "mention" || found.chats >= 2 || found.topicHits > 0

/** Characters on each side of a name, within its line, that count as next to it. */
const NEAR = 100

const accountRow = (store: CacheDatabase, account: string): number | undefined => {
  const row = store.prepare("SELECT id FROM accounts WHERE provider = 'telegram' AND external_id = ?").get(account)
  return row ? Number(row.id) : undefined
}

export const membershipOf = (store: CacheDatabase, account: string): Membership => {
  const usernames = new Set<string>()
  const telegramIds = new Set<string>()
  const id = accountRow(store, account)
  if (id === undefined) return { usernames, telegramIds }
  const rows = store
    .prepare(
      `SELECT external_id, username FROM chats
       WHERE account_id = ? AND (membership_state IS NULL OR membership_state IN ('joined', 'imported'))`,
    )
    .all(id)
  for (const row of rows) {
    telegramIds.add(String(row.external_id))
    if (row.username) usernames.add(String(row.username).toLowerCase())
  }
  return { usernames, telegramIds }
}

const parsedForward = (raw: unknown): { telegramId: string; title?: string } | undefined => {
  if (typeof raw !== "string") return undefined
  try {
    const forward = JSON.parse(raw) as { senderId?: unknown; senderName?: unknown }
    const id = typeof forward.senderId === "string" ? forward.senderId : undefined
    // Only channels and supergroups carry the `-100` mark; a forward from a person is not a chat to discover.
    if (!id?.startsWith("-100")) return undefined
    return { telegramId: id, ...(typeof forward.senderName === "string" ? { title: forward.senderName } : {}) }
  } catch {
    return undefined
  }
}

/**
 * Links, `@names` and forwards in one account's stored messages and chat descriptions. Reads the store only; the
 * text it reads stays in this function, and only counts, chat ids and dates come out.
 */
export const scanOwnChats = (store: CacheDatabase, account: string, terms: readonly string[]): OwnMention[] => {
  const id = accountRow(store, account)
  if (id === undefined) return []
  const words = terms.map((term) => term.toLowerCase())
  const onTopic = (text: string) => {
    const lower = text.toLowerCase()
    return words.some((word) => lower.includes(word))
  }
  // A long ad names the topic in one line and its author's @name in another: only the words around a name count.
  const nearTopic = (lower: string, name: string) => {
    const at = lower.indexOf(name)
    if (at < 0) return false
    const lineStart = lower.lastIndexOf("\n", at) + 1
    const lineEnd = lower.indexOf("\n", at)
    const from = Math.max(lineStart, at - NEAR)
    const to = Math.min(lineEnd < 0 ? lower.length : lineEnd, at + name.length + NEAR)
    return onTopic(lower.slice(from, to))
  }
  const found = new Map<string, OwnMention>()
  const count = (
    key: string,
    reference: OwnMention["reference"],
    via: OwnMention["via"],
    chat: string,
    at: string,
    topic: boolean,
  ) => {
    const known = found.get(key)
    const entry = known ?? { reference, via, mentions: 0, chats: 0, lastMentionedAt: at, topicHits: 0, from: new Set() }
    if (via === "link" && entry.via !== "link") entry.via = "link"
    if (via === "forward" && entry.via === "mention") entry.via = "forward"
    entry.mentions++
    if (!entry.from.has(chat)) {
      entry.from.add(chat)
      entry.chats++
    }
    if (at > entry.lastMentionedAt) entry.lastMentionedAt = at
    if (topic) entry.topicHits++
    if (!known) found.set(key, entry)
  }
  const read = (text: string, chat: string, at: string) => {
    const lower = text.toLowerCase()
    const links = linkReferences(text)
    for (const reference of links)
      count(
        referenceKey(reference),
        reference,
        "link",
        chat,
        at,
        nearTopic(lower, "username" in reference ? reference.username : reference.invite.toLowerCase()),
      )
    const linked = new Set(links.flatMap((one) => ("username" in one ? [one.username] : [])))
    for (const username of mentionReferences(text))
      if (!linked.has(username)) count(`@${username}`, { username }, "mention", chat, at, nearTopic(lower, username))
  }

  const messages = store
    .prepare(
      `SELECT m.text, m.forward, m.sent_at, c.external_id AS chat FROM messages m JOIN chats c ON c.id = m.chat_id
       WHERE m.account_id = ? AND m.deleted_at IS NULL
         AND (m.forward IS NOT NULL OR m.text LIKE '%t.me/%' OR m.text LIKE '%telegram.me/%' OR m.text LIKE '%@%')`,
    )
    .all(id)
  for (const row of messages) {
    const at = new Date(Number(row.sent_at)).toISOString()
    const chat = String(row.chat)
    const text = String(row.text ?? "")
    read(text, chat, at)
    const forward = parsedForward(row.forward)
    if (forward && forward.telegramId !== chat)
      count(`#${forward.telegramId}`, forward, "forward", chat, at, onTopic(text))
  }
  const described = store
    .prepare("SELECT external_id, description, updated_at FROM chats WHERE account_id = ? AND description IS NOT NULL")
    .all(id)
  for (const row of described)
    read(String(row.description), String(row.external_id), new Date(Number(row.updated_at)).toISOString())
  return [...found.values()].filter(keepsMention)
}
