import { describe, expect, it } from "vitest"
import { channelPreview, missingPage, pageCard } from "../testing/tme-pages.js"
import { linkReferences, mentionReferences } from "./links.js"
import { countOf, Pacer, parsePage, webReader } from "./web.js"

describe("t.me pages", () => {
  it("reads a channel preview: card, posts, links and forwards", () => {
    const card = parsePage(
      channelPreview({
        username: "acme_news",
        title: "Acme &amp; Co",
        description: "Новости. Чат: https://t.me/acme_chat",
        subscribers: "8.96M",
        channelId: 1234567,
        posts: [
          {
            id: 5,
            html: "Hello <b>there</b><br/>see t.me/+InviteHash123",
            at: "2026-12-01T10:00:00+00:00",
            views: "1.5K",
          },
          { id: 6, html: "relay", at: "2026-12-02T10:00:00+00:00", forwardedFrom: "other_feed" },
        ],
      }),
      "acme_news",
    )
    expect(card).toMatchObject({
      kind: "channel",
      title: "Acme & Co",
      members: 8_960_000,
      telegramId: "-1000001234567",
      forwards: ["other_feed"],
    })
    expect(card?.posts[0]).toEqual({
      postId: 5,
      postedAt: "2026-12-01T10:00:00.000Z",
      text: "Hello there\nsee t.me/+InviteHash123",
      views: 1500,
    })
    expect(card?.links).toEqual(expect.arrayContaining([{ username: "acme_chat" }, { invite: "InviteHash123" }]))
  })

  it("tells a group, a channel card and a person apart; a missing name is no card", () => {
    expect(parsePage(pageCard({ title: "Group", extra: "17 939 members, 828 online" }), "g")).toMatchObject({
      kind: "group",
      members: 17_939,
    })
    expect(parsePage(pageCard({ title: "Ch", extra: "1 200 subscribers" }), "c")).toMatchObject({
      kind: "channel",
      members: 1200,
    })
    expect(parsePage(pageCard({ title: "Ana", extra: "@ana_example" }), "ana_example")?.kind).toBe("person")
    expect(parsePage(missingPage, "nobody")).toBeUndefined()
  })

  it("counts as t.me writes them", () => {
    expect(countOf("12.3K")).toBe(12_300)
    expect(countOf("1 204")).toBe(1204)
    expect(countOf("many")).toBeUndefined()
  })

  it("waits between requests and asks only t.me, with a generic browser name", async () => {
    const slept: number[] = []
    let clock = 0
    const pacer = new Pacer(
      2000,
      async (ms) => {
        slept.push(ms)
        clock += ms
      },
      () => clock,
      () => 0.5,
    )
    const asked: { url: string; agent: string | null }[] = []
    const read = webReader({
      pacer,
      fetch: async (input, init) => {
        asked.push({ url: String(input), agent: new Headers(init?.headers).get("user-agent") })
        return new Response(missingPage, { status: 200 })
      },
    })
    await read("first_one")
    await read("second_one")
    expect(slept).toEqual([2000])
    expect(asked.map((one) => one.url)).toEqual(["https://t.me/s/first_one", "https://t.me/s/second_one"])
    expect(asked[0]?.agent).toMatch(/^Mozilla\/5\.0/)
    await expect(
      webReader({ pacer, fetch: async () => new Response("", { status: 429 }) })("third_one"),
    ).rejects.toMatchObject({ code: "rate_limited" })
    await expect(
      webReader({ pacer, fetch: async () => new Response("", { status: 503 }) })("fourth_one"),
    ).rejects.toMatchObject({ code: "provider_error", message: "t.me answered HTTP 503" })
    await expect(
      webReader({
        pacer,
        fetch: async () => new Response("", { status: 302, headers: { location: "https://elsewhere.example/" } }),
      })("fifth_one"),
    ).rejects.toMatchObject({ message: expect.stringMatching(/redirected away from t\.me/) })
  })

  it("reads at most about 2 MB of a page", async () => {
    const pacer = new Pacer(0, async () => {})
    const page = channelPreview({
      username: "big_feed",
      title: "Big",
      description: "d",
      subscribers: "1",
      channelId: 1,
      posts: [],
    })
    const huge = `${page}${"x".repeat(5_000_000)}`
    const card = await webReader({ pacer, fetch: async () => new Response(huge, { status: 200 }) })("big_feed")
    expect(card?.title).toBe("Big")
  })
})

describe("chat references", () => {
  it("finds public names and invites, and leaves Telegram's own paths and addresses alone", () => {
    expect(
      linkReferences(
        "https://t.me/Design_Jobs t.me/s/feed_one telegram.me/joinchat/AbCdEfGh123 t.me/addlist/xyz t.me/c/1/2 t.me/+Zz12345678",
      ),
    ).toEqual([
      { username: "design_jobs" },
      { username: "feed_one" },
      { invite: "AbCdEfGh123" },
      { invite: "Zz12345678" },
    ])
    expect(mentionReferences("write @ux_group or mail me@example.com, @ab is too short")).toEqual(["ux_group"])
  })
})
