import type {
  DiscoveryTelegram,
  FoundPost,
  FullChannel,
  PostPage,
  PostSearchQuota,
  PublicChat,
} from "../discover/port.js"
import type { Feature } from "./feature.js"
import { getMarkedPeerId, Long, type tl } from "./mtcute.js"

type RawChannel = tl.RawChannel

const isChannel = (chat: tl.TypeChat): chat is RawChannel => chat._ === "channel"

const usernameOf = (chat: RawChannel): string | undefined =>
  chat.username ?? chat.usernames?.find((one) => one.active)?.username

const publicChatOf = (chat: RawChannel): PublicChat => {
  const username = usernameOf(chat)
  return {
    telegramId: String(getMarkedPeerId(chat.id, "channel")),
    ...(username ? { username: username.toLowerCase() } : {}),
    kind: chat.broadcast ? "channel" : chat.megagroup || chat.gigagroup ? "group" : "unknown",
    title: chat.title,
    ...(chat.participantsCount === undefined ? {} : { members: chat.participantsCount }),
    joined: chat.left !== true && chat.min !== true,
    ...(chat.left === true ? { left: true } : {}),
  }
}

const quotaOf = (flood: tl.TypeSearchPostsFlood): PostSearchQuota => ({
  // queryIsFree marks a cached query that takes no slot at all; remains > 0 is a free slot left today.
  free: flood.queryIsFree === true || flood.remains > 0,
  totalDaily: flood.totalDaily,
  remains: flood.remains,
  ...(flood.waitTill === undefined ? {} : { waitTill: new Date(flood.waitTill * 1000).toISOString() }),
  stars: Number(flood.starsAmount.toString()),
})

/**
 * Discovery over one connection. Telegram needs a channel's access hash for every call after the first, so each
 * channel it hands back is remembered for the rest of the run; a username it did not hand back costs a resolve.
 */
export const telegramDiscovery = (feature: Feature): DiscoveryTelegram => {
  const known = new Map<string, tl.TypeInputChannel>()
  const remember = (chats: readonly tl.TypeChat[]): Map<number, PublicChat> => {
    const seen = new Map<number, PublicChat>()
    for (const chat of chats) {
      if (!isChannel(chat)) continue
      const found = publicChatOf(chat)
      if (chat.accessHash && !chat.min)
        known.set(found.telegramId, { _: "inputChannel", channelId: chat.id, accessHash: chat.accessHash })
      seen.set(chat.id, found)
    }
    return seen
  }
  const inputOf = async (telegramId: string): Promise<tl.TypeInputChannel> =>
    known.get(telegramId) ?? (await feature.client.resolveChannel(Number(telegramId)))

  return {
    searchPublic: (query, limit) =>
      feature.call(async () => {
        const found = await feature.client.call({ _: "contacts.search", q: query, limit })
        const chats = remember(found.chats)
        return found.results.flatMap((peer) => (peer._ === "peerChannel" ? (chats.get(peer.channelId) ?? []) : []))
      }),
    resolveUsername: (username) =>
      feature.call(async () => {
        const resolved = await feature.client.call({ _: "contacts.resolveUsername", username })
        if (resolved.peer._ !== "peerChannel") return undefined
        return remember(resolved.chats).get(resolved.peer.channelId)
      }),
    recommendations: (telegramId) =>
      feature.call(async () => {
        const channel = await inputOf(telegramId)
        const found = await feature.client.call({ _: "channels.getChannelRecommendations", channel })
        return [...remember(found.chats).values()]
      }),
    fullChannel: (telegramId) =>
      feature.call(async (): Promise<FullChannel> => {
        const channel = await inputOf(telegramId)
        const found = await feature.client.call({ _: "channels.getFullChannel", channel })
        const chats = remember(found.chats)
        const full = found.fullChat
        if (full._ !== "channelFull") return {}
        const linked = full.linkedChatId === undefined ? undefined : chats.get(full.linkedChatId)
        return {
          ...(full.about ? { about: full.about } : {}),
          ...(full.participantsCount === undefined ? {} : { members: full.participantsCount }),
          ...(full.pinnedMsgId === undefined ? {} : { pinnedId: full.pinnedMsgId }),
          ...(linked ? { linked } : {}),
        }
      }),
    messageText: (telegramId, messageId) =>
      feature.call(async () => {
        const channel = await inputOf(telegramId)
        const found = await feature.client.call({
          _: "channels.getMessages",
          channel,
          id: [{ _: "inputMessageID", id: messageId }],
        })
        if (found._ === "messages.messagesNotModified") return undefined
        const [message] = found.messages
        return message?._ === "message" && message.message.trim().length > 0 ? message.message : undefined
      }),
    postSearchQuota: (query) =>
      feature.call(async () => quotaOf(await feature.client.call({ _: "channels.checkSearchPostsFlood", query }))),
    searchPosts: (query, { limit, stars, after }) => {
      const search = async (): Promise<PostPage> => {
        let offsetPeer: tl.TypeInputPeer = { _: "inputPeerEmpty" }
        if (after) {
          const channel = known.get(after.telegramId)
          if (channel?._ !== "inputChannel") return { posts: [] }
          offsetPeer = { _: "inputPeerChannel", channelId: channel.channelId, accessHash: channel.accessHash }
        }
        const found = await feature.client.call({
          _: "channels.searchPosts",
          query,
          offsetRate: after?.rate ?? 0,
          offsetPeer,
          offsetId: after?.postId ?? 0,
          limit,
          ...(stars === undefined ? {} : { allowPaidStars: Long.fromNumber(stars) }),
        })
        if (found._ === "messages.messagesNotModified") return { posts: [] }
        const chats = remember(found.chats)
        const posts = found.messages.flatMap((message): FoundPost[] => {
          if (message._ !== "message" || message.peerId._ !== "peerChannel") return []
          const chat = chats.get(message.peerId.channelId)
          if (!chat) return []
          return [
            {
              chat,
              postId: message.id,
              postedAt: new Date(message.date * 1000).toISOString(),
              text: message.message,
              ...(message.views === undefined ? {} : { views: message.views }),
            },
          ]
        })
        const slice = found._ === "messages.messagesSlice" ? found : undefined
        const last = found.messages.at(-1)
        const lastChat = last?.peerId?._ === "peerChannel" ? chats.get(last.peerId.channelId) : undefined
        // Telegram's docs: the next offset_rate is next_rate, or the last message's date when it is absent.
        const more = slice?.nextRate !== undefined || found.messages.length >= limit
        return {
          posts,
          ...(more && last && lastChat
            ? {
                next: {
                  rate: slice?.nextRate ?? (last._ === "messageEmpty" ? 0 : last.date),
                  telegramId: lastChat.telegramId,
                  postId: last.id,
                },
              }
            : {}),
          ...(slice?.searchFlood ? { quotaAfter: quotaOf(slice.searchFlood) } : {}),
        }
      }
      return stars === undefined
        ? feature.call(search)
        : feature.write(`the search may have run and cost ${stars} Stars; a repeat may cost them again`, search)
    },
  }
}
