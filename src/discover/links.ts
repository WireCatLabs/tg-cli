/** A public chat named by its username, or a private one by its invite hash. */
export type ChatReference = { username: string } | { invite: string }

// t.me paths that name a Telegram feature rather than a chat (core.telegram.org/api/links).
const RESERVED = new Set([
  "addemoji",
  "addlist",
  "addstickers",
  "addtheme",
  "bg",
  "boost",
  "c",
  "confirmphone",
  "contact",
  "giftcode",
  "invoice",
  "iv",
  "joinchat",
  "login",
  "m",
  "nft",
  "proxy",
  "s",
  "setlanguage",
  "share",
  "socks",
])

const USERNAME = /^[a-z][a-z0-9_]{3,30}[a-z0-9]$/i

/** Telegram compares usernames case-insensitively; one spelling keeps one candidate. */
export const normalUsername = (name: string): string | undefined => {
  const bare = name.replace(/^@/, "")
  if (!USERNAME.test(bare) || bare.includes("__")) return undefined
  if (RESERVED.has(bare.toLowerCase())) return undefined
  return bare.toLowerCase()
}

const LINK =
  /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/(\+[\w-]{8,}|joinchat\/[\w-]{8,}|s\/\w+|\w+)/gi
const MENTION = /(?:^|[^\w@./])@(\w{5,32})\b/g

/** One chat a link in `text` points at: invites, public usernames and `t.me/s/` previews. */
export const linkReferences = (text: string): ChatReference[] => {
  const found: ChatReference[] = []
  for (const [, path = ""] of text.matchAll(LINK)) {
    if (path.startsWith("+")) found.push({ invite: path.slice(1) })
    else if (path.toLowerCase().startsWith("joinchat/")) found.push({ invite: path.slice("joinchat/".length) })
    else {
      const username = normalUsername(path.toLowerCase().startsWith("s/") ? path.slice(2) : path)
      if (username) found.push({ username })
    }
  }
  return found
}

/** `@name` outside an address or a link; it may name a person as well as a chat. */
export const mentionReferences = (text: string): string[] =>
  [...text.matchAll(MENTION)].flatMap(([, name = ""]) => normalUsername(name) ?? [])

export const referenceKey = (reference: ChatReference): string =>
  "username" in reference ? `@${reference.username}` : `+${reference.invite}`

export const publicLink = (username: string): string => `https://t.me/${username}`
export const inviteLink = (invite: string): string => `https://t.me/+${invite}`
