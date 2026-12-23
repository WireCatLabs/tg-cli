import { type Chat, type ChatCard, type Page, pickChat } from "@wirecat/cli-core"
import type { Feature } from "./feature.js"
import { groupCount, membersOf } from "./groups.js"
import { peerToChat, toChat, toMember } from "./map.js"
import type { Dialog, InputPeerLike, TelegramClient } from "./mtcute.js"

const SAVED = new Set(["me", "self", "saved"])

interface DialogWalk {
  chats: ReturnType<typeof everyChat>
  /** Read past the last page, to tell whether there is more; the next page starts with them. */
  held: Chat[]
  at: number
  until: number
  /** The list ended, and chats were still moving: one of them may be missing from it. */
  cut: boolean
}

/** Where the last page of `chats` stopped; any other offset, a failure or a minute's gap starts a new walk. */
export interface Walking {
  walk?: DialogWalk | undefined
}

/** Pages of one listing come about a second apart; a page asked for later than this reads fresh dialogs. */
const DIALOG_WALK_KEPT_MS = 60_000

const PAGE = 100
/** Reads from the top for chats that moved; an account where each read finds one more is not worth more requests. */
const MOVED_READS = 5

/**
 * Each chat once; returns whether every chat was named. With archived chats kept, Telegram's dialog pages bring the
 * pinned chats again further down: 8 of 1361 were listed twice on 2026-10-01, and a pinned chat's title then matched
 * itself as two chats.
 *
 * Telegram pages by the time of the last message, so a chat that gets one during the walk jumps above the page being
 * read and is in none. It is at the top then: the top is read again, down to the newest message of the walk's start,
 * until that finds nothing. A list that named every chat marks the others as left.
 */
async function* everyChat(client: TelegramClient, reads: number): AsyncGenerator<Chat, boolean> {
  const seen = new Set<string>()
  const unseen = (dialog: Dialog): Chat[] => {
    const chat = toChat(dialog)
    if (seen.has(chat.id)) return []
    seen.add(chat.id)
    return [chat]
  }
  const newestOf = ({ isPinned, lastMessage }: Dialog) => (isPinned ? undefined : lastMessage?.date.getTime())

  let start: number | undefined
  let read = 0
  for await (const dialog of client.iterDialogs({ archived: "keep" })) {
    read++
    start ??= newestOf(dialog)
    yield* unseen(dialog)
  }
  if (read < PAGE || start === undefined) return true
  for (let again = 0; again < reads; again++) {
    let moved = false
    for await (const dialog of client.iterDialogs({ archived: "keep" })) {
      if ((newestOf(dialog) ?? start) < start) break
      for (const chat of unseen(dialog)) {
        moved = true
        yield chat
      }
    }
    if (!moved) return true
  }
  return false
}

const pull = async (walk: DialogWalk, wanted: number): Promise<Chat[]> => {
  const chats = walk.held
  while (chats.length < wanted) {
    const next = await walk.chats.next()
    if (next.done) {
      walk.cut ||= next.value === false
      break
    }
    chats.push(next.value)
  }
  return chats
}

const newWalk = (client: TelegramClient, reads = MOVED_READS): DialogWalk => ({
  chats: everyChat(client, reads),
  held: [],
  at: 0,
  until: 0,
  cut: false,
})

/** A name is matched against the dialogs and answered as the chat it found; anything else goes to Telegram as it is. */
const peerOf = async (client: TelegramClient, reference: string): Promise<InputPeerLike | Chat> => {
  const trimmed = reference.trim()
  if (SAVED.has(trimmed.toLowerCase())) return "me"
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed)
  if (trimmed.startsWith("@")) return trimmed.slice(1)

  // A name marks nothing as left, so it is not worth another request.
  return pickChat(trimmed, await pull(newWalk(client, 0), Number.POSITIVE_INFINITY))
}

export const inputOf = async (client: TelegramClient, reference: string): Promise<InputPeerLike> => {
  const peer = await peerOf(client, reference)
  return typeof peer === "object" && "kind" in peer ? Number(peer.id) : peer
}

/**
 * Telegram lists dialogs by position; `limit` unset is every one. The next page goes on with the walk the
 * last one left off, so paging through N chats asks Telegram for each dialog once, not once per page.
 */
export const chats = (
  { call, client }: Feature,
  walking: Walking,
  { limit, offset }: { limit?: number; offset: number },
): Promise<Page<Chat>> =>
  call(async () => {
    if (limit === undefined) {
      const walk = newWalk(client)
      const items = await pull(walk, Number.POSITIVE_INFINITY)
      return { items: items.slice(offset), hasMore: walk.cut }
    }
    const resumed = walking.walk
    walking.walk = undefined
    const walk: DialogWalk =
      resumed && offset > 0 && resumed.at === offset && Date.now() < resumed.until ? resumed : newWalk(client)
    const pulled = await pull(walk, offset - walk.at + limit + 1)
    const items = pulled.slice(offset - walk.at, offset - walk.at + limit)
    walk.held = pulled.slice(offset - walk.at + limit)
    walk.at = offset + items.length
    walk.until = Date.now() + DIALOG_WALK_KEPT_MS
    walking.walk = walk
    // A cut list has nothing on its next page either; its first page says it does not name every chat.
    return { items, hasMore: walk.held.length > 0 || (offset === 0 && walk.cut) }
  })

/** The chat as its dialog describes it, and for a group, who is in it — at most 200, Telegram's cap. */
export const chat = (feature: Feature, reference: string): Promise<ChatCard> =>
  feature.call(async () => {
    const peer = await feature.inputOf(reference)
    const [dialog] = await feature.client.getPeerDialogs(peer)
    const found = dialog ? dialog.peer : await feature.client.getPeer(peer)
    const chat = dialog ? toChat(dialog) : peerToChat(found)
    if (chat.kind !== "group") return { ...chat, members: null }
    const members = await membersOf(feature, peer)
    return {
      ...chat,
      participantsCount: await groupCount(feature, found, members?.total ?? null),
      members: members?.map((member) => toMember(member.user)) ?? null,
    }
  })

/** The chat a reference names — by title, id, `@username` or `me` — so a write can be checked before it goes. */
export const resolve = ({ call, client }: Feature, reference: string): Promise<Chat> =>
  call(async () => {
    const peer = await peerOf(client, reference)
    return typeof peer === "object" && "kind" in peer ? peer : peerToChat(await client.getPeer(peer))
  })
