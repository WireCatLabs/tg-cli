import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { captureStreams, memoryKeyring } from "@wirecat/cli-base"
import { openStore } from "@wirecat/cli-core"
import { describe, expect, it } from "vitest"
import { run } from "./program.js"
import { chat, message, scripted } from "./testing/scripted.js"

const OWNER = "1"
const key = { provider: "telegram", account: OWNER }

// Laid out as Telegram Desktop's JSON writer (export_output_json.cpp) writes a full export; every name is invented.
const desktopExport = {
  about: "Here is the data you requested.",
  personal_information: { user_id: Number(OWNER), first_name: "Owner", last_name: "", phone_number: "+00 000 0000" },
  chats: {
    about: "This page lists all chats from this export.",
    list: [
      {
        name: "Acme Test Expats",
        type: "public_supergroup",
        id: 1234567890,
        messages: [
          {
            id: -999999990,
            type: "message",
            date: "2020-01-01T10:00:00",
            date_unixtime: "1577872800",
            from: "Ana",
            from_id: "user777",
            text: "before the group became a supergroup",
            text_entities: [{ type: "plain", text: "before the group became a supergroup" }],
          },
          {
            id: 42,
            type: "message",
            date: "2026-09-26T12:00:00",
            date_unixtime: "1790416800",
            from: "Ana",
            from_id: "user777",
            text: "synthetic text 42",
            text_entities: [{ type: "plain", text: "synthetic text 42" }],
          },
          {
            id: 43,
            type: "service",
            date: "2026-09-26T12:01:00",
            date_unixtime: "1790416860",
            actor: "Bruno Quilez",
            actor_id: "user778",
            action: "invite_members",
            members: ["Carla Mestre"],
            text: "",
            text_entities: [],
          },
          {
            id: 44,
            type: "message",
            date: "2026-09-26T12:02:00",
            date_unixtime: "1790416920",
            edited: "2026-09-26T12:03:00",
            edited_unixtime: "1790416980",
            from: "Owner",
            from_id: `user${OWNER}`,
            reply_to_message_id: 42,
            file: "files/plan.pdf",
            file_name: "plan.pdf",
            file_size: 2048,
            mime_type: "application/pdf",
            text: [
              "see ",
              { type: "bold", text: "the plan" },
              " for ",
              { type: "mention_name", text: "Ana", user_id: 777 },
            ],
            text_entities: [
              { type: "plain", text: "see " },
              { type: "bold", text: "the plan" },
              { type: "plain", text: " for " },
              { type: "mention_name", text: "Ana", user_id: 777 },
            ],
          },
        ],
      },
      {
        name: "Ana",
        type: "personal_chat",
        id: 777,
        messages: [
          {
            id: 9001,
            type: "message",
            date: "2026-09-25T09:00:00",
            date_unixtime: "1790326800",
            from: "Ana Oldname",
            from_id: "user777",
            photo: "(File not included. Change data exporting settings to download.)",
            width: 1280,
            height: 720,
            text: "",
            text_entities: [],
          },
        ],
      },
      {
        name: "Old friends",
        type: "private_group",
        id: 555,
        messages: [
          {
            id: 9002,
            type: "message",
            date: "2026-09-24T09:00:00",
            date_unixtime: "1790240400",
            from: "Carla Mestre",
            from_id: "user779",
            text: "hola",
            text_entities: [{ type: "plain", text: "hola" }],
          },
        ],
      },
    ],
  },
  left_chats: {
    about: "This page lists all supergroups and channels from this export that you've left.",
    list: [
      {
        name: "Acme Test Announcements",
        type: "private_channel",
        id: 12345,
        messages: [
          {
            id: 7,
            type: "message",
            date: "2025-03-01T09:00:00",
            date_unixtime: "1740819600",
            from: "Acme Test Announcements",
            from_id: "channel12345",
            forwarded_from: "Dario Ferrer",
            forwarded_from_id: "user780",
            text: "release notes",
            text_entities: [{ type: "plain", text: "release notes" }],
          },
        ],
      },
    ],
  },
}

const SUPERGROUP = chat.id
const SHORT_CHANNEL = "-1000000012345"

const write = (root: string, name: string, data: unknown) => {
  const path = join(root, name)
  writeFileSync(path, JSON.stringify(data))
  return path
}

const setUp = () => {
  const root = mkdtempSync(join(tmpdir(), "tg-import-"))
  const env = {
    ...process.env,
    MESSAGING_STORE: join(root, "messages.db"),
    WCTG_CONFIG_DIR: join(root, "config"),
    WCTG_STATE_DIR: join(root, "state"),
    WCTG_API_ID: "1",
    WCTG_API_HASH: "h",
  }
  const synced = message("42", {
    reactions: { total: 3, counts: [{ reaction: "👍", count: 3 }], mine: null },
    providerMetadata: { views: 120, link: "https://t.me/acme_test_expats/42" },
  })
  const tg = async (argv: string[]) => {
    const streams = captureStreams()
    const code = await run(argv, {
      streams,
      tty: false,
      keyring: memoryKeyring(),
      env,
      adapter: () => scripted({ self: () => OWNER, history: async () => ({ items: [synced], hasMore: false }) }),
    })
    return { code, stdout: streams.stdout.join(""), stderr: streams.stderr.join("") }
  }
  const imported = async (argv: string[]) => {
    const result = await tg(argv)
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).item
  }
  return { root, env, tg, imported }
}

const stored = async (path: string, chatId: string) => {
  const store = await openStore({ path })
  try {
    const page = await store.messages.messages(key, chatId, { limit: 50 })
    const listed = await store.chats.chats(key, { limit: 50 })
    const all = await store.chats.chats(key, { limit: 50, includeLeft: true })
    return {
      messages: page.items,
      listed: listed.items.some((one) => one.id === chatId),
      chat: all.items.find((one) => one.id === chatId),
    }
  } finally {
    await store.close()
  }
}

describe("tg <profile> import", () => {
  it("keys an export as a sync does: a synced twin stays one untouched row, a second import adds nothing", async () => {
    const { root, env, tg, imported } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const path = write(root, "result.json", desktopExport)

    const preview = await imported(["personal", "import", path, "--dry-run", "--json"])
    expect(preview).toMatchObject({ dry_run: true, messages: { new: 4, unchanged: 1 } })
    expect((await stored(env.MESSAGING_STORE, SHORT_CHANNEL)).messages).toEqual([])

    expect(await imported(["personal", "import", path, "--yes", "--json"])).toEqual({
      profile: "personal",
      account: OWNER,
      dry_run: false,
      chats: { new: 3, known: 1, left: 1 },
      messages: { new: 4, unchanged: 1 },
      skipped: { migrated_group_message: 1, service_message: 1 },
    })
    expect(await imported(["personal", "import", path, "--yes", "--json"])).toMatchObject({
      chats: { new: 0, known: 4, left: 0 },
      messages: { new: 0, unchanged: 5 },
    })

    const group = await stored(env.MESSAGING_STORE, SUPERGROUP)
    expect(group.messages.map((one) => one.id)).toEqual(["42", "44"])
    expect(group.messages[0]).toMatchObject({
      text: "synthetic text 42",
      reactions: { total: 3 },
      providerMetadata: { views: 120, link: "https://t.me/acme_test_expats/42" },
    })
    expect(group.messages[1]).toMatchObject({
      senderId: OWNER,
      outgoing: true,
      text: "see the plan for Ana",
      editedAt: "2026-09-26T10:03:00.000Z",
      replyToId: "42",
      mentions: ["777"],
      attachments: [{ kind: "document", name: "plan.pdf", size: 2048, mime: "application/pdf" }],
    })
    expect(group.chat?.membershipState).toBeUndefined()

    const channel = await stored(env.MESSAGING_STORE, SHORT_CHANNEL)
    expect(channel.chat).toMatchObject({ kind: "channel", title: "Acme Test Announcements", membershipState: "left" })
    expect(channel.listed).toBe(false)
    expect(channel.messages[0]).toMatchObject({
      senderId: SHORT_CHANNEL,
      forwardedFrom: { senderId: "780", senderName: "Dario Ferrer" },
    })
    expect((await stored(env.MESSAGING_STORE, "-555")).chat).toMatchObject({ kind: "group", title: "Old friends" })
    const dialog = await stored(env.MESSAGING_STORE, "777")
    expect(dialog.chat).toMatchObject({ kind: "dialog", title: "Ana" })
    expect(dialog.messages[0]?.attachments).toEqual([{ kind: "photo", width: 1280, height: 720 }])
    expect(dialog.messages[0]?.senderName).toBe("Ana")
    const store = await openStore({ path: env.MESSAGING_STORE })
    try {
      const ana = await store.people.personOf({ provider: "telegram", id: "777" })
      expect(ana?.identities.find((one) => one.id === "777")?.name).toBe("Ana")
      // A personal chat is named by its partner's user id and records no members, as a sync saves it.
      const contacts = await store.people.contacts(key, { order: "recent", limit: 10 })
      expect(contacts.items.map(({ id, lastMessagedAt }) => [id, lastMessagedAt])).toEqual([
        ["777", "2026-09-25T09:00:00.000Z"],
      ])
    } finally {
      await store.close()
    }
  })

  it("marks bot and verification-code chats so their contacts are found as a bot and a service", async () => {
    const { root, env, tg, imported } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const said = (id: number, from: string, fromId: string) => ({
      id,
      type: "message",
      date: "2026-09-25T09:00:00",
      date_unixtime: "1790326800",
      from,
      from_id: fromId,
      text: "synthetic",
      text_entities: [{ type: "plain", text: "synthetic" }],
    })
    const [, ana] = desktopExport.chats.list
    const withServices = {
      ...desktopExport,
      chats: {
        ...desktopExport.chats,
        list: [
          ana,
          { name: "BotFather", type: "bot_chat", id: 93372553, messages: [said(1, "BotFather", "user93372553")] },
          // Replies holds other people's messages: Ana writing there must stay a person.
          { name: "Replies", type: "replies", id: 1271266957, messages: [said(2, "Ana", "user777")] },
          {
            name: "Verification Codes",
            type: "verification_codes",
            id: 489000,
            messages: [said(3, "Codes", "user489000")],
          },
          { name: "Telegram", type: "personal_chat", id: 777000, messages: [said(4, "Telegram", "user777000")] },
        ],
      },
    }

    await imported(["personal", "import", write(root, "result.json", withServices), "--yes", "--json"])

    const store = await openStore({ path: env.MESSAGING_STORE })
    try {
      const kind = async (filter: { kind: "person" | "bot" | "service" }) =>
        (await store.people.contacts(key, { order: "name", limit: 10, ...filter })).items.map(({ id }) => id)
      expect(await kind({ kind: "person" })).toEqual(["777"])
      expect(await kind({ kind: "bot" })).toEqual(["93372553"])
      expect(await kind({ kind: "service" })).toEqual(["489000", "777000"])
    } finally {
      await store.close()
    }
  })

  it("imports one chat's export, which has no chat list", async () => {
    const { root, tg, imported } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const [supergroup] = desktopExport.chats.list
    expect(
      await imported(["personal", "import", write(root, "chat.json", supergroup), "--yes", "--json"]),
    ).toMatchObject({
      chats: { new: 0, known: 1 },
      messages: { new: 1, unchanged: 1 },
    })
  })

  it("writes only with --yes, and not at all where the profile denies store.import", async () => {
    const { root, env, tg } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const path = write(root, "result.json", desktopExport)
    const unconfirmed = await tg(["personal", "import", path, "--json"])
    expect(JSON.parse(unconfirmed.stderr).error.code).toBe("confirmation_required")
    expect((await tg(["personal", "config", "set", "permissions.store.import", "deny"])).code).toBe(0)
    const denied = await tg(["personal", "import", path, "--yes", "--json"])
    expect(JSON.parse(denied.stderr).error.code).toBe("permission_error")
    expect((await stored(env.MESSAGING_STORE, SHORT_CHANNEL)).chat).toBeUndefined()
  })

  it("imports on a readonly store.import with --yes, as it only adds to this computer's store", async () => {
    const { root, env, tg } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const path = write(root, "result.json", desktopExport)
    expect((await tg(["personal", "config", "set", "permissions.store.import", "readonly"])).code).toBe(0)
    const unconfirmed = await tg(["personal", "import", path, "--json"])
    expect(JSON.parse(unconfirmed.stderr).error.code).toBe("confirmation_required")
    const imported = await tg(["personal", "import", path, "--yes", "--json"])
    expect(imported.code, imported.stderr).toBe(0)
    expect((await stored(env.MESSAGING_STORE, SHORT_CHANNEL)).chat).toBeDefined()
  })

  it("refuses an export another account made", async () => {
    const { root, tg } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const other = { ...desktopExport, personal_information: { user_id: 2 } }
    const result = await tg(["personal", "import", write(root, "result.json", other), "--yes", "--json"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("exported by Telegram account 2")
    const saved = { name: null, type: "saved_messages", id: 2, messages: [] }
    const theirs = await tg(["personal", "import", write(root, "saved.json", saved), "--yes", "--json"])
    expect(theirs.stderr).toContain("Saved Messages are account 2's")
  })

  it("streams a big export: text split across read chunks stays whole, contacts are not chats", async () => {
    const { root, env, tg, imported } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const text = (n: number) => `привет ${n} 🚀👍🏽 café`
    const busy = Array.from({ length: 3000 }, (_, index) => ({
      id: index + 1,
      type: "message",
      date_unixtime: String(1790000000 + index),
      from: "Ana",
      from_id: "user777",
      text: text(index + 1),
    }))
    const channelDirect = [
      { id: 1, type: "message", date_unixtime: "1790000000", from: "Owner", from_id: `user${OWNER}`, text: "hola" },
      { id: 2, type: "message", date_unixtime: "1790000060", from: "Shop", from_id: "channel4242", text: "¡gracias!" },
    ]
    const big = {
      about: "Here is the data you requested.",
      contacts: { about: "contacts", list: [{ first_name: "Ana", last_name: "", phone_number: "+00", user_id: 777 }] },
      chats: {
        about: "chats",
        list: [
          { name: "Busy group", type: "private_group", id: 888, messages: busy },
          { name: "Shop", type: "personal_chat", id: 4242, messages: channelDirect },
        ],
      },
      // After the chats: the account is checked once the whole file is read, before anything is written.
      personal_information: { user_id: Number(OWNER) },
    }
    const path = write(root, "result.json", big)
    expect(await imported(["personal", "import", path, "--yes", "--json"])).toMatchObject({
      chats: { new: 2, known: 0 },
      messages: { new: 3002, unchanged: 0 },
    })
    const store = await openStore({ path: env.MESSAGING_STORE })
    try {
      expect(await store.messages.countMessages(key, "-888")).toBe(3000)
      const page = await store.messages.messages(key, "-888", { limit: 3000 })
      expect(page.items.map((one) => one.text).sort()).toEqual(busy.map((one) => one.text).sort())
      const group = (await store.chats.chats(key, { limit: 50 })).items.find((one) => one.id === "-888")
      expect(group?.lastMessageAt).toBe(new Date((1790000000 + 2999) * 1000).toISOString())
    } finally {
      await store.close()
    }
    expect((await stored(env.MESSAGING_STORE, "-1000000004242")).messages.map((one) => one.text)).toEqual([
      "hola",
      "¡gracias!",
    ])
    expect((await stored(env.MESSAGING_STORE, "4242")).chat).toBeUndefined()

    const other = write(root, "other.json", { ...big, personal_information: { user_id: 2 } })
    const refused = await tg(["personal", "import", other, "--yes", "--json"])
    expect(refused.stderr).toContain("exported by Telegram account 2")
  })

  it("refuses a file cut short or broken before it writes anything", async () => {
    const { root, env, tg } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const whole = JSON.stringify(desktopExport)
    const cut = join(root, "cut.json")
    writeFileSync(cut, whole.slice(0, whole.length - 40))
    const short = await tg(["personal", "import", cut, "--yes", "--json"])
    expect(JSON.parse(short.stderr).error).toMatchObject({
      code: "validation_error",
      message: expect.stringMatching(/ends at byte \d+ before its JSON does/),
    })
    const broken = join(root, "broken.json")
    writeFileSync(broken, whole.replace('"release notes"', '"release notes" oops'))
    const invalid = await tg(["personal", "import", broken, "--yes", "--json"])
    const { message } = JSON.parse(invalid.stderr).error
    expect(message).toMatch(/not valid JSON \(broken at byte \d+ of \d+\)/)
    expect(message).not.toContain("oops")
    expect((await stored(env.MESSAGING_STORE, "777")).chat).toBeUndefined()
  })

  it("gives a full archive an hour, not a long command's 5 minutes", async () => {
    const { tg } = setUp()
    const help = await tg(["personal", "import", "--help"])
    expect(help.stdout).toContain("Its limit is --timeout, else 60 min")
  })

  it("names the profiles there are when the one asked for does not exist", async () => {
    const { root, tg } = setUp()
    expect((await tg(["personal", "messages", "list", SUPERGROUP, "--json"])).code).toBe(0)
    const result = await tg(["nobody", "import", write(root, "result.json", desktopExport), "--json"])
    expect(result.code).not.toBe(0)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: "not_found",
      message: expect.stringMatching(/no profile named "nobody" — profiles here: personal/),
      details: { profiles: ["personal"] },
    })
  })
})
