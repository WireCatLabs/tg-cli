import { existsSync } from "node:fs"
import { CliError, isCliError } from "@wirecat/cli-base"
import {
  type BotMcp,
  type BotMessenger,
  BotTokenStore,
  botCopy,
  checkWords,
  environmentOf,
  type RunBotCommand,
} from "@wirecat/cli-core"
import { resolveSettings, TG } from "../app.js"
import { telegramBotAdapter } from "../bot/adapter.js"
import { BOT_ADMIN_RIGHTS } from "../bot/map.js"
import { proxiedFetch } from "../bot/proxy.js"
import { TelegramBotTransport } from "../bot/transport.js"
import { botSessionFile, sessionFile } from "../paths.js"
import type { Check, TelegramAdapter } from "../telegram/adapter.js"
import { apiCredentials } from "../telegram/credentials.js"
import { resolveProxy } from "../telegram/proxy.js"
import { type Adapter, type Environment, proxyOption, SKILL } from "./context.js"

type Run = (argv: string[], environment?: Environment) => Promise<number>

/** tg's `run` as the shared bot MCP server calls it; a test adds its keyring and Bot API stand-in as `extra`. */
export const botMcpRun =
  (run: Run, extra: Environment = {}): RunBotCommand =>
  (argv, environment) =>
    run(argv, { ...extra, ...environment })

/** `bot mcp`. The program hands in its own `run`: importing it here would close a loop through the program. */
export const botMcp = (run: Run): BotMcp => ({ program: async () => botMcpRun(run), skill: SKILL })

/** What the shared `bot` commands need from tg: a Telegram Bot API client, and the keyring a test hands in. */
export const TELEGRAM_BOT: BotMessenger = {
  app: TG,
  provider: "telegram-bot",
  name: "Telegram",
  identity: true,
  adminRights: BOT_ADMIN_RIGHTS,
  resolveSettings,
  fetching: {
    page: 100,
    pause: "1s",
    maxPages: 10,
    orderBy: "id",
    from: "start at this message, by its t.me link, inclusive; otherwise the newest message already known",
  },
  connect: async (command, token, { stop, events, history, track } = {}) => {
    const environment = environmentOf<Environment>(command)
    const env = environment.env ?? process.env
    const settings = resolveSettings(command.optsWithGlobals(), { env, kind: "bot" })
    const { profile } = settings
    const words = checkWords<Check>("tg", profile)
    const through = resolveProxy(settings, {
      env,
      checks: words,
      ...(environment.keyring ? { keyring: environment.keyring } : {}),
    })
    const fetch = environment.botFetch ?? (through ? proxiedFetch(through.proxy) : undefined)
    const adapter = telegramBotAdapter(
      new TelegramBotTransport({
        token,
        ...(fetch ? { fetch } : {}),
        ...(stop ? { signal: stop } : {}),
        ...(events ? { events } : {}),
      }),
    )
    if (!history) return adapter
    const readCredentials = (profile: string) =>
      apiCredentials({ profile, env, ...(environment.keyring ? { keyring: environment.keyring } : {}) }).read()
    const credentials = readCredentials(profile)
    if (!credentials)
      throw new CliError(
        "authentication_error",
        `bot messages sync needs Telegram app credentials — run \`tg ${profile} session start\` first, or set WCTG_API_ID and WCTG_API_HASH`,
      )
    const botId = token.split(":", 1)[0] ?? ""
    if (!/^\d+$/.test(botId)) throw new CliError("authentication_error", "the bot token has no valid bot id")
    const reader = await (environment.botHistory ?? (await import("../telegram/bot-history.js")).openBotHistory)({
      credentials,
      sessionPath: botSessionFile(profile, botId, env),
      token,
      checks: words,
      ...history,
      ...proxyOption(through),
      ...(stop ? { stop } : {}),
      ...(events ? { events } : {}),
      ...(track ? { track } : {}),
      newest: async (chat) => {
        const copy = botCopy("telegram-bot")
        const known = await copy.read((store) => store.messages.messages(copy.accountOf(botId), chat, { limit: 1 }))
        if (known.items[0]) return known.items[0].id
        const personalPath = sessionFile(profile, env)
        if (!existsSync(personalPath) && !environment.adapter) return undefined
        let personal: Adapter | TelegramAdapter | undefined
        try {
          personal = environment.adapter
            ? await environment.adapter({ credentials, sessionPath: personalPath })
            : await (await import("../telegram/adapter.js")).TelegramAdapter.open({
                credentials,
                sessionPath: personalPath,
                checks: words,
                ...proxyOption(through),
              })
          track?.(personal)
          return (await personal.history?.(chat, { limit: 1 }))?.items[0]?.id
        } catch (error) {
          if (!isCliError(error)) throw error
          // The owner's account is not in that chat: it knows no newest message, as documented.
          if (error.code === "not_found" || error.code === "permission_error") return undefined
          throw new CliError(
            error.code,
            `this profile's personal session could not say what the chat's newest message is: ${error.message}. ` +
              "Give --until-id <message link> to do without it",
            error.details,
          )
        } finally {
          await personal?.close()
        }
      },
    })
    return { ...adapter, historyBefore: reader.historyBefore, close: reader.close }
  },
  tokenStore: (command, profile) => {
    const { keyring, env } = environmentOf<Environment>(command)
    return new BotTokenStore({ app: TG, profile, ...(env ? { env } : {}), ...(keyring ? { keyring } : {}) })
  },
}
