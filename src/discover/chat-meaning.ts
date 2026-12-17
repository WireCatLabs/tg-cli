import type { DiscoveryDb } from "./db.js"
import {
  type Embeddable,
  MEANING_MODEL,
  type Nearness,
  nearnessOf,
  type OpenPostEmbedder,
  textHash,
} from "./meaning.js"
import { type RankedChat, rankChats, textKey } from "./rank.js"

/**
 * A chat the words missed is listed when its profile is at least this near the topic, and among the nearest few. e5's
 * cosines sit close together: on six of the owner's topics over 2,954 profiles the median was 0.80 to 0.82 and the top
 * 5% began at 0.83 to 0.85 (2026-12-17), so 0.8 alone would let most chats through; the cap keeps the list short.
 */
export const CHAT_MEANING_FLOOR = 0.85
export const CHAT_MEANING_NEAREST = 30

/** The newest posts that go into a chat's profile: enough to say what it is about, few enough to embed fast. */
export const PROFILE_POSTS = 5
const PROFILE_POST_CHARS = 300
/** e5-small reads about 512 tokens; a longer profile would be cut by the model anyway. */
const PROFILE_CHARS = 1500

/**
 * What each candidate chat is about, as one text: its title, its description, and its newest kept posts. A text posted
 * in more than one chat is left out: an ad pasted into many chats says nothing about any of them (#1023, #1025). A
 * chat with no title is left out too: only an `@name` is known, and a name is not a topic.
 */
export const chatProfiles = (db: DiscoveryDb): Embeddable[] => {
  const posts = db.database.prepare("SELECT chat_id, text FROM posts ORDER BY coalesce(posted_at, '') DESC").all()
  const chatsOf = new Map<string, Set<number>>()
  for (const row of posts) {
    const key = textKey(String(row.text))
    const chats = chatsOf.get(key) ?? new Set<number>()
    chats.add(Number(row.chat_id))
    chatsOf.set(key, chats)
  }
  const newest = new Map<number, string[]>()
  for (const row of posts) {
    const text = String(row.text).trim()
    const key = textKey(text)
    const chat = Number(row.chat_id)
    const kept = newest.get(chat) ?? []
    if (text.length === 0 || (chatsOf.get(key)?.size ?? 0) > 1 || kept.length >= PROFILE_POSTS) continue
    if (kept.some((one) => textKey(one) === key)) continue
    kept.push(text.slice(0, PROFILE_POST_CHARS))
    newest.set(chat, kept)
  }
  return db.database
    .prepare("SELECT id, title, description FROM chats WHERE status = 'candidate' AND title IS NOT NULL")
    .all()
    .map((row) => {
      const id = Number(row.id)
      const text = [row.title, row.description, ...(newest.get(id) ?? [])]
        .filter((part) => typeof part === "string" && part.trim().length > 0)
        .join("\n")
        .slice(0, PROFILE_CHARS)
      return { id, text, hash: textHash(text) }
    })
}

export interface FoundChats {
  ranked: RankedChat[]
  /** How the meaning half went: absent when it was not asked for. */
  meaning?: Nearness
}

/** The candidate chats by their words and sources, and by meaning too when a model can be opened. */
export const discoverChatsRanked = async (
  db: DiscoveryDb,
  account: string,
  terms: readonly string[],
  meaning?: { open: OpenPostEmbedder; note: (line: string) => void },
): Promise<FoundChats> => {
  if (!meaning) return { ranked: rankChats(db, account, terms) }
  const near = await chatNearness(db, terms, meaning.open, meaning.note)
  if ("unavailable" in near) return { ranked: rankChats(db, account, terms), meaning: near }
  return {
    ranked: rankChats(db, account, terms, {
      cosine: near.cosine,
      floor: CHAT_MEANING_FLOOR,
      nearest: CHAT_MEANING_NEAREST,
    }),
    meaning: near,
  }
}

/** Each candidate chat's cosine to the nearest term, by chat id; the profiles' vectors are kept in `chat_vectors`. */
export const chatNearness = async (
  db: DiscoveryDb,
  terms: readonly string[],
  open: OpenPostEmbedder,
  note: (line: string) => void,
): Promise<Nearness> => {
  const profiles = chatProfiles(db)
  db.forgetVectors(new Set(profiles.map((one) => one.hash)), "chat_vectors")
  return nearnessOf(db, "chat_vectors", profiles, terms, open, (count) =>
    note(
      `embedding what ${count} chat${count === 1 ? " is" : "s are"} about with ${MEANING_MODEL} to rank them by ` +
        "meaning; later searches reuse the vectors",
    ),
  )
}
