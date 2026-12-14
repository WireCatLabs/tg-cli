import { CliError, isCliError } from "@wirecat/cli-base"
import { type FetchLike, hostFetch } from "@wirecat/cli-base/http"
import { type ChatReference, linkReferences, normalUsername } from "./links.js"
import type { ChatKind } from "./port.js"

export interface WebPost {
  postId: number
  postedAt: string | null
  text: string
  views: number | null
}

/** What t.me shows anyone without a login: a channel's last posts, a group's card only. */
export interface WebCard {
  username: string
  kind: ChatKind | "person"
  title?: string
  description?: string
  members?: number
  telegramId?: string
  posts: WebPost[]
  /** Chats the description and the posts link to, and the channels the posts were forwarded from. */
  links: ChatReference[]
  forwards: string[]
}

/** A browser's generic name: the request says nothing about the owner or this tool. */
export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

const decoded = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
      if (entity.startsWith("#")) return String.fromCodePoint(Number(entity.slice(1)))
      return ENTITIES[entity.toLowerCase()] ?? whole
    })
    .trim()

/** The inner HTML of the first element with this class, up to its own closing tag when it holds no `<div>`. */
const block = (html: string, className: string): string | undefined => {
  const at = html.search(new RegExp(`<div class="${className}"[^>]*>`))
  if (at < 0) return undefined
  const start = html.indexOf(">", at) + 1
  const end = html.indexOf("</div>", start)
  return end < 0 ? undefined : html.slice(start, end)
}

/** "17 939", "8.96M", "12.3K": t.me writes counts for people, not for programs. */
export const countOf = (written: string): number | undefined => {
  const plain = written.replace(/[\s  ,]/g, "")
  const match = /^(\d+(?:\.\d+)?)([KM]?)$/i.exec(plain)
  if (!match) return undefined
  const scale = { "": 1, K: 1_000, M: 1_000_000 }[match[2]?.toUpperCase() ?? ""] ?? 1
  return Math.round(Number(match[1]) * scale)
}

const counterOf = (html: string, type: string): number | undefined => {
  const pattern = new RegExp(
    `<span class="counter_value">([^<]+)</span>\\s*<span class="counter_type">${type}</span>`,
    "i",
  )
  const match = pattern.exec(html)
  return match?.[1] ? countOf(match[1]) : undefined
}

/** The post's channel, read from the preview's view token; absent or unreadable, the id stays unknown. */
const telegramIdOf = (html: string): string | undefined => {
  const token = /data-view="([A-Za-z0-9_-]+)"/.exec(html)?.[1]
  if (!token) return undefined
  try {
    const view = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as { c?: unknown }
    // Telegram marks a channel's id as -(10^12 + id); the token carries -id.
    return typeof view.c === "number" && view.c < 0 ? String(-(1e12 - view.c)) : undefined
  } catch {
    return undefined
  }
}

const postsOf = (html: string, username: string): Pick<WebCard, "posts" | "links" | "forwards"> => {
  const posts: WebPost[] = []
  const links: ChatReference[] = []
  const forwards: string[] = []
  const parts = html.split(/<div class="tgme_widget_message_wrap[^"]*"[^>]*>/).slice(1)
  for (const part of parts) {
    const post = new RegExp(`data-post="${username}/(\\d+)"`, "i").exec(part)?.[1]
    if (!post) continue
    const textHtml = extractText(part)
    const time = /<time datetime="([^"]+)"/.exec(part)?.[1]
    const views = /<span class="tgme_widget_message_views">([^<]+)</.exec(part)?.[1]
    const text = decoded(textHtml)
    posts.push({
      postId: Number(post),
      postedAt: time ? new Date(time).toISOString() : null,
      text,
      views: views ? (countOf(views) ?? null) : null,
    })
    const hrefs = [...textHtml.matchAll(/href="([^"]+)"/g)].map(([, href = ""]) => href)
    for (const reference of linkReferences(`${hrefs.join(" ")} ${text}`)) links.push(reference)
    const from = /class="tgme_widget_message_forwarded_from_name"[^>]*href="https?:\/\/t\.me\/(\w+)/.exec(part)?.[1]
    const forwarded = from ? normalUsername(from) : undefined
    if (forwarded) forwards.push(forwarded)
  }
  return { posts, links, forwards }
}

/** A post's text runs to the `</div>` that closes it; it holds only inline tags, never a `<div>` of its own. */
const extractText = (part: string): string => {
  const at = part.search(/<div class="tgme_widget_message_text[^"]*"[^>]*>/)
  if (at < 0) return ""
  const start = part.indexOf(">", at) + 1
  const end = part.indexOf("</div>", start)
  return end < 0 ? "" : part.slice(start, end)
}

/** Reads a `t.me/s/<name>` page, or the `t.me/<name>` card it redirects a group or a person to. */
export const parsePage = (html: string, username: string): WebCard | undefined => {
  const empty = { posts: [], links: [], forwards: [] }
  if (html.includes('class="tgme_channel_info"')) {
    const title = block(html, "tgme_channel_info_header_title")
    const description = block(html, "tgme_channel_info_description")
    const members = counterOf(html, "subscribers")
    const telegramId = telegramIdOf(html)
    const found = postsOf(html, username)
    return {
      username,
      kind: "channel",
      ...(title ? { title: decoded(title) } : {}),
      ...(description ? { description: decoded(description) } : {}),
      ...(members === undefined ? {} : { members }),
      ...(telegramId ? { telegramId } : {}),
      ...found,
      links: [...(description ? linkReferences(description) : []), ...found.links],
    }
  }
  const title = block(html, "tgme_page_title")
  if (title === undefined) return undefined
  const extra = decoded(block(html, "tgme_page_extra") ?? "")
  const description = block(html, "tgme_page_description")
  const counted = /^([\d\s  .,KM]+)\s+(members|subscribers)/i.exec(extra)
  const kind = counted ? (counted[2]?.toLowerCase() === "members" ? "group" : "channel") : "person"
  const members = counted?.[1] ? countOf(counted[1]) : undefined
  return {
    username,
    kind,
    title: decoded(title),
    ...(description ? { description: decoded(description) } : {}),
    ...(members === undefined ? {} : { members }),
    ...empty,
    links: description ? linkReferences(decoded(description)) : [],
  }
}

/** Waits between requests to one host, with jitter so a run does not tick like a clock. */
export class Pacer {
  #last = Number.NEGATIVE_INFINITY

  constructor(
    private readonly intervalMs: number,
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  async wait(): Promise<void> {
    const gap = this.intervalMs * (0.75 + this.random() * 0.5)
    const due = this.#last + gap - this.now()
    if (due > 0) await this.sleep(due)
    this.#last = this.now()
  }
}

export const WEB_HOSTS = ["t.me"]

/** One polite reader of t.me: paced, only that host, no cookie, no sign-in, nothing about the owner in the request. */
export const webReader = (options: { fetch?: FetchLike; pacer: Pacer; timeoutMs?: number }) => {
  const send = hostFetch({
    hosts: WEB_HOSTS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    timeoutMs: options.timeoutMs ?? 20_000,
  })
  return async (username: string): Promise<WebCard | undefined> => {
    await options.pacer.wait()
    let response: Response
    try {
      response = await send(`https://t.me/s/${username}`, {
        headers: { "user-agent": USER_AGENT, accept: "text/html", "accept-language": "en" },
      })
    } catch (error) {
      // hostFetch words a refused host for the CLI's developer; here it can only be a redirect away from t.me.
      if (isCliError(error) && error.code === "configuration_error")
        throw new CliError("provider_error", "t.me redirected away from t.me; the previews stop for this run")
      throw error
    }
    if (response.status === 429)
      throw new CliError("rate_limited", "t.me asked to slow down; the previews stop for this run", {
        provider_error: "HTTP 429",
      })
    // An unknown name is a 200 page without a title, so another status says nothing about the chat itself.
    if (!response.ok) throw new CliError("provider_error", `t.me answered HTTP ${response.status}`)
    return parsePage(await cappedText(response, PAGE_MAX_BYTES), username)
  }
}

const PAGE_MAX_BYTES = 2_000_000

/** A preview page is about 100 KB; reading past the cap is a page this parser has no use for. */
const cappedText = async (response: Response, max: number): Promise<string> => {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
    if (size >= max) {
      await reader.cancel()
      break
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}
