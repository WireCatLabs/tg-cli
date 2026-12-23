import { describe, expect, it } from "vitest"
import { telegramDiscovery } from "./discovery.js"
import { type Feature, unknownIfUnanswered } from "./feature.js"
import { Long, tl } from "./mtcute.js"

// Shaped as Telegram's TL objects; every id, name and text is invented.
const rawChannel = (id: number, fields: Record<string, unknown> = {}) => ({
  _: "channel",
  id,
  accessHash: Long.fromNumber(id * 7),
  title: `Synthetic ${id}`,
  photo: { _: "chatPhotoEmpty" },
  date: 0,
  ...fields,
})

const featureWith = (answers: Record<string, (request: Record<string, unknown>) => unknown>) => {
  const asked: Record<string, unknown>[] = []
  const client = {
    call: async (request: Record<string, unknown>) => {
      asked.push(request)
      const answer = answers[String(request._)]
      if (!answer) throw new Error(`unexpected ${String(request._)}`)
      return answer(request)
    },
    resolveChannel: async (id: number) => ({ _: "inputChannel", channelId: id, accessHash: Long.ZERO }),
  }
  const call = (work: () => Promise<unknown>) => work()
  const write = (what: string, work: () => Promise<unknown>) =>
    work().catch((error) => {
      throw unknownIfUnanswered(error, what)
    })
  const feature = { client, call, write } as unknown as Feature
  return { feature, asked }
}

describe("telegramDiscovery", () => {
  it("**says a paid search that failed at Telegram may have cost Stars**, and a free one only failed", async () => {
    const { feature } = featureWith({
      "channels.searchPosts": () => {
        throw new tl.RpcError(500, "INTERNAL")
      },
    })
    const discovery = telegramDiscovery(feature)
    await expect(discovery.searchPosts("designer", { limit: 20, stars: 15 })).rejects.toMatchObject({
      code: "outcome_unknown",
      message: expect.stringContaining("15 Stars"),
    })
    await expect(discovery.searchPosts("designer", { limit: 20 })).rejects.toThrow("INTERNAL")
  })

  it("reads a group's pinned message id and that one message, without joining", async () => {
    const { feature, asked } = featureWith({
      "channels.getFullChannel": () => ({
        _: "messages.chatFull",
        fullChat: { _: "channelFull", id: 31, about: "Rules below", pinnedMsgId: 5 },
        chats: [rawChannel(31, { megagroup: true })],
        users: [],
      }),
      "channels.getMessages": (request) => ({
        _: "messages.channelMessages",
        messages:
          (request.id as { id: number }[])[0]?.id === 5
            ? [{ _: "message", id: 5, message: "No ads here" }]
            : [{ _: "messageEmpty", id: 6 }],
        chats: [],
        users: [],
      }),
    })
    const discovery = telegramDiscovery(feature)
    expect(await discovery.fullChannel("-1000000000031")).toMatchObject({ about: "Rules below", pinnedId: 5 })
    expect(await discovery.messageText("-1000000000031", 5)).toBe("No ads here")
    expect(await discovery.messageText("-1000000000031", 6)).toBeUndefined()
    expect(asked.map((one) => one._)).toEqual([
      "channels.getFullChannel",
      "channels.getMessages",
      "channels.getMessages",
    ])
    expect(asked[1]).toMatchObject({ channel: { channelId: 31 }, id: [{ _: "inputMessageID", id: 5 }] })
  })

  it("maps a directory search to public chats, and reuses the access hash it was handed", async () => {
    const { feature, asked } = featureWith({
      "contacts.search": () => ({
        _: "contacts.found",
        myResults: [],
        results: [
          { _: "peerChannel", channelId: 11 },
          { _: "peerChannel", channelId: 12 },
          { _: "peerUser", userId: 5 },
        ],
        chats: [
          rawChannel(11, { broadcast: true, username: "Feed_Eleven", participantsCount: 300, left: true }),
          rawChannel(12, { megagroup: true, usernames: [{ _: "username", username: "group_twelve", active: true }] }),
        ],
        users: [],
      }),
      "channels.getChannelRecommendations": () => ({
        _: "messages.chats",
        chats: [rawChannel(13, { broadcast: true, username: "near_one" })],
      }),
    })
    const discovery = telegramDiscovery(feature)
    const found = await discovery.searchPublic("design", 20)
    expect(found).toEqual([
      {
        telegramId: "-1000000000011",
        username: "feed_eleven",
        kind: "channel",
        title: "Synthetic 11",
        members: 300,
        joined: false,
        left: true,
      },
      { telegramId: "-1000000000012", username: "group_twelve", kind: "group", title: "Synthetic 12", joined: true },
    ])
    const near = await discovery.recommendations("-1000000000011")
    expect(near.map((one) => one.username)).toEqual(["near_one"])
    expect(asked[1]).toMatchObject({ channel: { _: "inputChannel", channelId: 11 } })
  })

  it("resolves a username, reads a discussion link and the post search quota", async () => {
    const { feature } = featureWith({
      "contacts.resolveUsername": (request) =>
        request.username === "a_channel"
          ? { peer: { _: "peerChannel", channelId: 21 }, chats: [rawChannel(21, { broadcast: true })], users: [] }
          : { peer: { _: "peerUser", userId: 3 }, chats: [], users: [] },
      "channels.getFullChannel": () => ({
        _: "messages.chatFull",
        fullChat: { _: "channelFull", id: 21, about: "About it", participantsCount: 99, linkedChatId: 22 },
        chats: [rawChannel(21, { broadcast: true }), rawChannel(22, { megagroup: true, username: "its_chat" })],
        users: [],
      }),
      "channels.checkSearchPostsFlood": (request) =>
        request.query === "design"
          ? {
              _: "searchPostsFlood",
              totalDaily: 10,
              remains: 0,
              waitTill: 1_800_000_000,
              starsAmount: Long.fromNumber(15),
            }
          : { _: "searchPostsFlood", totalDaily: 10, remains: 4, starsAmount: Long.fromNumber(15) },
    })
    const discovery = telegramDiscovery(feature)
    expect((await discovery.resolveUsername("a_channel"))?.kind).toBe("channel")
    expect(await discovery.resolveUsername("a_person")).toBeUndefined()
    expect(await discovery.fullChannel("-1000000000021")).toMatchObject({
      about: "About it",
      members: 99,
      linked: { username: "its_chat", kind: "group" },
    })
    expect(await discovery.postSearchQuota("design")).toEqual({
      free: false,
      totalDaily: 10,
      remains: 0,
      waitTill: new Date(1_800_000_000_000).toISOString(),
      stars: 15,
    })
    expect((await discovery.postSearchQuota("logo")).free).toBe(true)
  })

  it("passes a price only when given one, and maps the posts found", async () => {
    const { feature, asked } = featureWith({
      "channels.searchPosts": () => ({
        _: "messages.messagesSlice",
        messages: [
          {
            _: "message",
            id: 7,
            peerId: { _: "peerChannel", channelId: 31 },
            date: 1_790_000_000,
            message: "need a designer",
            views: 12,
          },
          { _: "messageService", id: 8, peerId: { _: "peerChannel", channelId: 31 }, date: 0 },
        ],
        chats: [rawChannel(31, { broadcast: true, username: "posts_here" })],
        users: [],
      }),
    })
    const discovery = telegramDiscovery(feature)
    const free = await discovery.searchPosts("designer", { limit: 20 })
    expect(free.posts).toEqual([
      expect.objectContaining({
        postId: 7,
        text: "need a designer",
        views: 12,
        postedAt: new Date(1_790_000_000_000).toISOString(),
      }),
    ])
    expect(free.next).toBeUndefined()
    expect(free.quotaAfter).toBeUndefined()
    expect(asked[0]?.allowPaidStars).toBeUndefined()
    await discovery.searchPosts("designer", { limit: 20, stars: 15 })
    expect(String(asked[1]?.allowPaidStars)).toBe("15")
  })

  it("hands back the quota after the search and a cursor for the next page", async () => {
    const { feature, asked } = featureWith({
      "channels.searchPosts": (request) => ({
        _: "messages.messagesSlice",
        count: 40,
        nextRate: request.offsetId === 0 ? 1_790_000_500 : undefined,
        searchFlood: { _: "searchPostsFlood", totalDaily: 10, remains: 6, starsAmount: Long.fromNumber(15) },
        messages: [
          {
            _: "message",
            id: request.offsetId === 0 ? 41 : 40,
            peerId: { _: "peerChannel", channelId: 32 },
            date: 1_790_000_000,
            message: "logo designer wanted",
          },
        ],
        chats: [rawChannel(32, { broadcast: true, username: "page_one" })],
        users: [],
      }),
    })
    const discovery = telegramDiscovery(feature)
    const first = await discovery.searchPosts("logo", { limit: 1 })
    expect(first.quotaAfter).toMatchObject({ remains: 6, totalDaily: 10, free: true })
    expect(first.next).toEqual({ rate: 1_790_000_500, telegramId: "-1000000000032", postId: 41 })
    const second = await discovery.searchPosts("logo", { limit: 1, ...(first.next ? { after: first.next } : {}) })
    expect(asked[1]).toMatchObject({
      offsetRate: 1_790_000_500,
      offsetId: 41,
      offsetPeer: { _: "inputPeerChannel", channelId: 32 },
    })
    expect(second.next).toMatchObject({ rate: 1_790_000_000, postId: 40 })
    expect(
      await discovery.searchPosts("logo", { limit: 1, after: { rate: 1, telegramId: "-1009", postId: 1 } }),
    ).toEqual({ posts: [] })
  })
})
