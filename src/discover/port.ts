export type ChatKind = "channel" | "group" | "unknown"

/** A public chat as Telegram's directory describes it; `telegramId` is the marked id (`-100…`). */
export interface PublicChat {
  telegramId: string
  username?: string
  kind: ChatKind
  title: string
  members?: number
  /** Whether the account is in it: a candidate it already reads is not a discovery. */
  joined: boolean
  /** Telegram says the account was in it and left. */
  left?: boolean
}

export interface FullChannel {
  about?: string
  members?: number
  /** The id of the pinned message, where a group usually states its rules. */
  pinnedId?: number
  /** The channel's discussion group, or the channel a discussion group belongs to. */
  linked?: PublicChat
}

export interface PostSearchQuota {
  free: boolean
  totalDaily: number
  remains: number
  /** When the free quota comes back, ISO 8601. */
  waitTill?: string
  /** What one more search costs now, in Stars. */
  stars: number
}

export interface FoundPost {
  chat: PublicChat
  postId: number
  postedAt: string
  text: string
  views?: number
}

/** Where the next page of a post search starts. */
export interface PostCursor {
  rate: number
  telegramId: string
  postId: number
}

export interface PostPage {
  posts: FoundPost[]
  next?: PostCursor
  /** The quota as Telegram counts it after this search, when the answer carries it. */
  quotaAfter?: PostSearchQuota
}

/**
 * What discovery asks Telegram, in the domain's words. Only `searchPublic` and `searchPosts` take free text; every
 * other call names a chat Telegram already handed back or a username.
 */
export interface DiscoveryTelegram {
  searchPublic(query: string, limit: number): Promise<PublicChat[]>
  resolveUsername(username: string): Promise<PublicChat | undefined>
  recommendations(telegramId: string): Promise<PublicChat[]>
  fullChannel(telegramId: string): Promise<FullChannel>
  /** One message's text in a public chat, read without joining it; `undefined` when it is gone or has no text. */
  messageText(telegramId: string, messageId: number): Promise<string | undefined>
  postSearchQuota(query: string): Promise<PostSearchQuota>
  /**
   * `stars` is the price `postSearchQuota` reported, passed only when the owner allowed spending it. `after` asks
   * for the next page, which Telegram does not count against the quota.
   */
  searchPosts(query: string, options: { limit: number; stars?: number; after?: PostCursor }): Promise<PostPage>
}
