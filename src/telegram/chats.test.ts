import { iterDialogs } from "@mtcute/core/methods.js"
import { describe, expect, it } from "vitest"
import { freshHomeEachTest } from "../testing/fresh-home.js"
import { scripted, tg } from "../testing/scripted.js"
import { chats, type Walking } from "./chats.js"
import type { Feature } from "./feature.js"
import { Long } from "./mtcute.js"

type Request = { offsetDate: number; limit: number }

const COUNT = 250
const MOVED = 200

/** Telegram with 250 dialogs, paged as `messages.getDialogs` pages them: by the time of the last message. */
const server = () => {
  const lastAt = new Map(Array.from({ length: COUNT }, (_, index) => [index + 1, 1_790_000_000 - index * 60]))
  let clock = 1_790_010_000
  const state = {
    requests: 0,
    /** Runs before the request of that number is answered. */
    before: (_request: number) => {},
    write: (id: number) => lastAt.set(id, clock++),
    leave: (id: number) => lastAt.delete(id),
  }
  const call = async ({ offsetDate, limit }: Request) => {
    state.requests++
    state.before(state.requests)
    const page = [...lastAt]
      .sort(([, a], [, b]) => b - a)
      .filter(([, at]) => !offsetDate || at < offsetDate)
      .slice(0, limit)
    return {
      _: "messages.dialogsSlice",
      count: lastAt.size,
      dialogs: page.map(([id, at]) => ({
        _: "dialog",
        peer: { _: "peerUser", userId: id },
        topMessage: at,
        readInboxMaxId: 0,
        readOutboxMaxId: 0,
        unreadCount: 0,
        unreadMentionsCount: 0,
        unreadReactionsCount: 0,
        notifySettings: { _: "peerNotifySettings" },
      })),
      messages: page.map(([id, at]) => ({
        _: "message",
        id: at,
        peerId: { _: "peerUser", userId: id },
        date: at,
        message: "synthetic",
      })),
      users: page.map(([id]) => ({ _: "user", id, accessHash: Long.ONE, firstName: `Person ${id}` })),
      chats: [],
    }
  }
  const client = { iterDialogs: (options: object) => iterDialogs({ call } as never, options) }
  const feature = { call: (work: () => unknown) => work(), client } as unknown as Feature
  return { state, feature }
}

freshHomeEachTest()

describe("a list of every chat", () => {
  const listed = (feature: Feature) => {
    const walking: Walking = {}
    const adapter = () => scripted({ chats: (window) => chats(feature, walking, window) })
    const ids = async (...more: string[]) => {
      const { stdout } = await tg(["default", "chats", "list", ...more, "--json"], { adapter })
      return new Set<string>(JSON.parse(stdout.join("")).items.map((item: { id: string }) => item.id))
    }
    return ids
  }

  it.each([
    ["--all", ["--all"]],
    ["a limit past the end", ["--limit", "500"]],
  ])("**holds a chat that got a message while it was read**, and does not mark it left: %s", async (_, window) => {
    const { state, feature } = server()
    const ids = listed(feature)
    state.before = (request) => {
      if (request === 2) state.write(MOVED)
    }

    expect((await ids(...window)).has(String(MOVED))).toBe(true)
    expect((await ids("--all", "--offline")).has(String(MOVED))).toBe(true)
  })

  it("still marks a chat the account left", async () => {
    const { state, feature } = server()
    const ids = listed(feature)
    expect((await ids("--all")).size).toBe(COUNT)
    state.leave(MOVED)
    await ids("--all")
    const kept = await ids("--all", "--offline")
    expect([kept.size, kept.has(String(MOVED))]).toEqual([COUNT - 1, false])
  })

  it("asks for one more page when nothing moved", async () => {
    const calm = server()
    await chats(calm.feature, {}, { offset: 0 })
    // Three pages and the empty one that ends them, then the top again.
    expect(calm.state.requests).toBe(5)
  })

  it.each([{ offset: 0 }, { offset: 0, limit: 500 }])(
    "**does not call the list whole while chats keep moving**: %o",
    async (window) => {
      const { state, feature } = server()
      state.before = (request) => {
        state.write(COUNT + request)
      }
      expect((await chats(feature, {}, window)).hasMore).toBe(true)
    },
  )
})
