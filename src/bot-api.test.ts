import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { captureStreams, memoryKeyring } from "@wirecat/cli-base"
import type { SchemaNode } from "@wirecat/cli-base/codegen/runtime"
import { identifier } from "@wirecat/cli-base/codegen/runtime"
import { apiFlagOf, apiJson, BotTokenStore, ChatRegistry } from "@wirecat/cli-core"
import { beforeEach, describe, expect, it } from "vitest"
import { TG } from "./app.js"
import { definitions } from "./bot/generated/definitions.js"
import { operations } from "./bot/generated/manifest.js"
import type { FetchLike } from "./bot/transport.js"
import { run } from "./program.js"
import { freshHomeEachTest } from "./testing/fresh-home.js"

const token = "123:synthetic_fixture_for_tests_only"
const managed = "456:synthetic_fixture_for_tests_only"
let keyring: ReturnType<typeof memoryKeyring>
let requests: { method: string; body: RequestInit["body"] }[]
let response: (method: string) => Response
const fetchApi: FetchLike = async (url, init) => {
  const method = url.split("/").at(-1) ?? ""
  requests.push({ method, body: init.body })
  return response(method)
}
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }))
const invoke = async (args: string[]) => {
  const streams = captureStreams()
  const code = await run(["api-test", "bot", "api", ...args, "--json"], {
    keyring,
    streams,
    tty: false,
    botFetch: fetchApi,
  })
  return { code, out: streams.stdout.join(""), err: streams.stderr.join("") }
}
freshHomeEachTest()
beforeEach(() => {
  keyring = memoryKeyring()
  new BotTokenStore({ app: TG, profile: "api-test", keyring }).writeKeyring(token)
  requests = []
  response = () => ok(true)
})

describe("the generated Telegram Bot API", () => {
  it("prints the native result and preserves integer digits in request and response", async () => {
    response = () => new Response('{"ok":true,"result":{"id":9007199254740993}}')
    const result = await invoke(["get-chat", "--chat-id", "9007199254740993"])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.out)).toEqual({ id: "9007199254740993" })
    expect(requests[0]?.body).toBe('{"chat_id":9007199254740993}')
  })

  it("validates fields and refuses offline calls and destructive operations without contacting Telegram", async () => {
    expect((await invoke(["get-chat-member", "--chat-id", "123", "--user-id", "{}"])).code).toBe(2)
    expect((await invoke(["get-me", "--offline"])).code).toBe(2)
    expect((await invoke(["get-updates"])).code).toBe(7)
    expect((await invoke(["send-gift", "--gift-id", "synthetic", "--user-id", "456"])).code).toBe(7)
    expect(requests).toEqual([])
  })

  it("uploads multiple schema-declared files, including nested media, without interpreting caption text", async () => {
    const root = mkdtempSync(join(tmpdir(), "api-files-"))
    const one = join(root, "one.png")
    const two = join(root, "two.png")
    writeFileSync(one, "one")
    writeFileSync(two, "two")
    const result = await invoke([
      "send-media-group",
      "--chat-id",
      "123",
      "--media",
      JSON.stringify([
        { type: "photo", media: `@${one}`, caption: "@literal" },
        { type: "photo", media: `@${two}` },
      ]),
    ])
    expect(result.code).toBe(0)
    const form = requests[0]?.body
    expect(form).toBeInstanceOf(FormData)
    if (!(form instanceof FormData)) throw new Error("expected multipart")
    const parts = [...form.entries()]
    expect(parts.filter(([, value]) => typeof value !== "string")).toHaveLength(2)
    expect(form.get("media")).toContain('"caption":"@literal"')
    expect(form.get("media")).toContain("attach://_api_file_0")
  })

  it("**refuses an @path from a known credential place before connecting**, unless bot api --allow-any-file", async () => {
    const root = mkdtempSync(join(tmpdir(), "api-protected-"))
    mkdirSync(join(root, ".ssh"))
    writeFileSync(join(root, ".ssh", "id_ed25519"), "synthetic key")
    const document = `@${join(root, ".ssh", "id_ed25519")}`
    const refused = await invoke(["send-document", "--chat-id", "123", "--document", document])
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("--allow-any-file")
    expect(requests).toEqual([])
    const sent = await invoke(["send-document", "--chat-id", "123", "--document", document, "--allow-any-file"])
    expect(sent.code).toBe(0)
    const before = await invoke(["--allow-any-file", "send-document", "--chat-id", "123", "--document", document])
    expect(before.code).toBe(0)
    expect(requests.map((request) => request.method)).toEqual(["sendDocument", "sendDocument"])
  })

  // Sparse elsewhere; Windows would write the file out.
  it.skipIf(process.platform === "win32")("refuses an @path file larger than it holds in memory", async () => {
    const big = join(mkdtempSync(join(tmpdir(), "api-big-")), "big.bin")
    writeFileSync(big, "")
    truncateSync(big, 257 * 1024 * 1024)
    const result = await invoke(["send-document", "--chat-id", "123", "--document", `@${big}`])
    expect(result.code).toBe(2)
    expect(result.err).toContain("MiB")
    expect(requests).toEqual([])
  })

  it("never retries unanswered writes and redacts submitted credentials from provider errors", async () => {
    response = () => {
      throw new Error("private transport text")
    }
    const uncertain = await invoke(["send-message", "--chat-id", "123", "--text", "synthetic"])
    expect(uncertain.code).not.toBe(0)
    expect(uncertain.err).toContain("outcome_unknown")
    expect(requests).toHaveLength(1)
    const root = mkdtempSync(join(tmpdir(), "api-secret-"))
    const body = join(root, "body.json")
    writeFileSync(body, JSON.stringify({ url: "https://example.invalid", secret_token: "synthetic-secret" }), {
      mode: 0o600,
    })
    response = () =>
      new Response(JSON.stringify({ ok: false, description: `invalid synthetic-secret ${token}` }), { status: 400 })
    const refused = await invoke(["set-webhook", "--body-file", body])
    expect(refused.err).not.toContain("synthetic-secret")
    expect(refused.err).not.toContain(token)
  })

  it("stores a returned credential in the explicit keyring destination and prints only its receipt", async () => {
    response = (method) =>
      method === "getManagedBotToken" ? ok(managed) : ok({ id: 456, is_bot: true, first_name: "Synthetic" })
    const result = await invoke(["get-managed-bot-token", "--user-id", "456", "--store-token", "api-managed-new"])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.out)).toEqual({ profile: "api-managed-new", id: "456", stored: "keyring" })
    expect(result.out + result.err).not.toContain(managed)
    expect(new BotTokenStore({ app: TG, profile: "api-managed-new", keyring }).readKeyring()).toBe(managed)
  })

  it("refuses missing destinations and identity mismatches before a credential-returning request", async () => {
    expect((await invoke(["get-managed-bot-token", "--user-id", "456"])).code).toBe(2)
    new ChatRegistry(TG, "api-managed-wrong").rememberBot("789")
    const mismatch = await invoke([
      "replace-managed-bot-token",
      "--user-id",
      "456",
      "--store-token",
      "api-managed-wrong",
    ])
    expect(mismatch.code).toBe(4)
    expect(requests).toEqual([])
  })
})

const bot = async (...args: string[]) => {
  const streams = captureStreams()
  const code = await run(["api-test", ...args, "--json"], { keyring, streams, tty: false, botFetch: fetchApi })
  return { code, answer: streams.stdout.length > 0 ? JSON.parse(streams.stdout.join("")) : undefined }
}

const REACHED = ["chat_id", "new_owner_chat_id", "user_id"]
const PEOPLE = operations.filter(
  ({ effect, id, parameters }) =>
    effect !== "read" &&
    !["replaceManagedBotToken", "setManagedBotAccessSettings"].includes(id) &&
    parameters.some(({ name }) => REACHED.includes(name)),
)

describe("the recipient list and native calls", () => {
  it.each(PEOPLE)("**refuses $id to a person or a chat not on it**", async (operation) => {
    await bot("config", "set", "--bot", `permissions.bot.api.${operation.command}`, "allow")
    await bot("bot", "recipients", "add", "-100111")
    const body = Object.fromEntries(
      operation.parameters
        .filter(({ required, name }) => required || REACHED.includes(name))
        .map(({ name, schema }) => [name, REACHED.includes(name) ? 456 : fixtureValue(schema)]),
    )
    const path = join(mkdtempSync(join(tmpdir(), "api-body-")), "request.json")
    writeFileSync(path, apiJson(body), { mode: 0o600 })

    expect((await invoke([operation.command, "--body-file", path])).code).toBe(7)
    expect(requests).toEqual([])
  })

  it("**lets a call reach a listed person**, by user_id or as a dialog, and names them in the journal", async () => {
    await bot("bot", "recipients", "add", "user:456")
    expect((await invoke(["verify-user", "--user-id", "456"])).code).toBe(0)
    expect((await invoke(["send-chat-action", "--chat-id", "456", "--action", "typing"])).code).toBe(0)
    const { answer } = await bot("bot", "sends", "list")
    expect(answer.items.map((item: { chat_id: string }) => item.chat_id)).toEqual(["user:456", "user:456"])
  })

  it("asks about the chat, not the person, when a call names both", async () => {
    await bot("bot", "recipients", "add", "-100111")
    await bot("config", "set", "--bot", "permissions.bot.api.ban-chat-member", "allow")
    expect((await invoke(["ban-chat-member", "--chat-id", "-100111", "--user-id", "456"])).code).toBe(0)
  })
})

describe("the bot's local copy after native calls", () => {
  it("**answers a message that went out even when the copy could not be kept**", async () => {
    response = (method) =>
      method === "getMe"
        ? new Response(JSON.stringify({ ok: false, error_code: 502, description: "Bad Gateway" }), { status: 502 })
        : ok(message(7, "hello"))
    const { code, out, err } = await invoke(["send-message", "--chat-id", "-100111", "--text", "hello"])
    expect(code, err).toBe(0)
    expect(out).toContain("hello")
    expect(err).toContain("not kept in the bot's local copy")
  })

  const from = { id: 123, is_bot: true, first_name: "Synthetic" }
  const message = (id: number, text: string) => ({
    message_id: id,
    chat: { id: -100111, type: "supergroup", title: "Team" },
    from,
    date: 1_759_312_800,
    text,
  })
  const kept = async () => {
    const { answer } = await bot("bot", "messages", "list", "-100111", "--offline")
    return answer.items.map((item: { id: string; text: string }) => [item.id, item.text])
  }

  it("**holds what they sent and edited, and drops what they deleted**", async () => {
    await bot("config", "set", "--bot", "permissions.bot.api.delete-messages", "allow")
    response = (method) =>
      ok(
        method === "getMe"
          ? from
          : method === "sendMessage"
            ? message(7, "hello")
            : method === "sendMediaGroup"
              ? [message(8, "one"), message(9, "two")]
              : method === "editMessageText"
                ? { ...message(7, "hello again"), edit_date: 1_759_312_900 }
                : true,
      )
    await invoke(["send-message", "--chat-id", "-100111", "--text", "hello"])
    await invoke(["send-media-group", "--chat-id", "-100111", "--media", '[{"type":"photo","media":"a"}]'])
    await invoke(["edit-message-text", "--chat-id", "-100111", "--message-id", "7", "--text", "hello again"])
    expect(await kept()).toEqual([
      ["7", "hello again"],
      ["8", "one"],
      ["9", "two"],
    ])

    expect((await invoke(["delete-messages", "--chat-id", "-100111", "--message-ids", "[7,8]"])).code).toBe(0)
    expect(await kept()).toEqual([["9", "two"]])
  })
})

const fixtureFile = join(mkdtempSync(join(tmpdir(), "api-contract-")), "fixture.bin")
writeFileSync(fixtureFile, "synthetic")
const fixtureValue = (node: SchemaNode, depth = 0): unknown => {
  if (depth > 30) throw new Error("nonproductive request recursion")
  switch (node.type) {
    case "ref": {
      const schema = definitions[identifier(node.ref)]
      if (!schema) throw new Error("missing request schema")
      return fixtureValue(schema, depth + 1)
    }
    case "union": {
      const first = node.of[0]
      if (!first) throw new Error("empty request union")
      return fixtureValue(first, depth + 1)
    }
    case "object":
      return Object.fromEntries(
        node.required.map((name) => {
          const schema = node.properties[name]
          if (!schema) throw new Error("missing required property")
          return [name, fixtureValue(schema, depth + 1)]
        }),
      )
    case "array":
      return [fixtureValue(node.items, depth + 1)]
    case "string":
      return node.format === "binary" ? `@${fixtureFile}` : (node.enum?.[0] ?? "synthetic")
    case "integer":
      return node.enum?.[0] ?? node.minimum ?? 1
    case "number":
      return node.minimum ?? 1
    case "boolean":
      return node.enum?.[0] ?? true
    default:
      throw new Error("unexpected Bot API request schema")
  }
}

describe("every generated native Telegram operation", () => {
  it.each(operations)(
    "executes $id against the synthetic transport with its declared field flags",
    async (operation) => {
      const streams = captureStreams()
      if (operation.effect === "destructive") {
        expect(
          await run(
            ["api-test", "config", "set", "--bot", `permissions.bot.api.${operation.command}`, "allow", "--json"],
            { keyring, streams, tty: false },
          ),
        ).toBe(0)
      }
      const flags: string[] = []
      const protectedFields: Record<string, unknown> = {}
      const fullBody: Record<string, unknown> = {}
      for (const parameter of operation.parameters) {
        const value = fixtureValue(parameter.schema)
        fullBody[parameter.name] = value
        if (parameter.sensitive) protectedFields[parameter.name] = value
        else flags.push(`--${apiFlagOf(parameter.name)}`, typeof value === "string" ? value : apiJson(value))
      }
      if (Object.keys(protectedFields).length) {
        const file = join(mkdtempSync(join(tmpdir(), "api-body-")), "request.json")
        writeFileSync(file, apiJson(protectedFields), { mode: 0o600 })
        flags.push("--body-file", file)
      }
      if (operation.response?.sensitive) {
        flags.push("--store-token", `api-contract-${operation.command}`)
        response = (method) =>
          method === operation.id
            ? ok("1:synthetic_fixture_for_tests_only")
            : ok({ id: 1, is_bot: true, first_name: "Synthetic" })
      }
      const result = await invoke([operation.command, ...flags])
      expect(result.code, result.err).toBe(0)
      expect(requests.filter((request) => request.method === operation.id)).toHaveLength(1)
      if (operation.request) {
        const containsSecret = (value: unknown): boolean =>
          value !== null &&
          typeof value === "object" &&
          Object.entries(value).some(
            ([name, child]) =>
              (["secret_token", "provider_token"].includes(name) && typeof child === "string" && child.length > 0) ||
              containsSecret(child),
          )
        const destination = operation.response?.sensitive ? ["--store-token", `api-contract-${operation.command}`] : []
        const body = await invoke([operation.command, "--body", apiJson(fullBody), ...destination])
        expect(body.code, body.err).toBe(containsSecret(fullBody) ? 2 : 0)
        const path = join(mkdtempSync(join(tmpdir(), "api-full-body-")), "request.json")
        writeFileSync(path, apiJson(fullBody), { mode: 0o600 })
        const file = await invoke([operation.command, "--body-file", path, ...destination])
        expect(file.code, file.err).toBe(0)
      }
    },
  )
})
