import { existsSync } from "node:fs"
import { dirname } from "node:path"
import { CliError, type KeyringStore } from "@wirecat/cli-base"
import type { FetchLike as WebFetch } from "@wirecat/cli-base/http"
import {
  asFirstWord,
  type BaseContext,
  type BaseEnvironment,
  type ConnectOptions,
  checkWords,
  environmentOf,
  type Messenger,
  type MessengerAdapter,
  type MessengerContext,
  messengerContext,
  privateFiles,
  type ServerSystem,
  withSqliteSidecars,
} from "@wirecat/cli-core"
import type { Command } from "commander"
import { resolveSettings, TG } from "../app.js"
import type { FetchLike } from "../bot/transport.js"
import type { OpenPostEmbedder } from "../discover/meaning.js"
import { isolated, sessionFile } from "../paths.js"
import { proxyLabel } from "../proxy.js"
import type { Check, TelegramAdapter } from "../telegram/adapter.js"
import type { BotHistoryOptions, BotHistoryReader } from "../telegram/bot-history.js"
import { type ApiCredentials, apiCredentials } from "../telegram/credentials.js"
import { resolveProxy } from "../telegram/proxy.js"
import { ADMIN_RIGHTS, GROUP_SETTINGS } from "../telegram/rights.js"
import type { UpdateEnvironment } from "../update.js"
import { TELEGRAM_REMOVAL } from "./account-removal.js"

export interface Environment extends BaseEnvironment {
  keyring?: KeyringStore
  update?: UpdateEnvironment
  /** Tests hand in a scripted Telegram. */
  adapter?: (
    options: { credentials: ApiCredentials; sessionPath: string } & ConnectOptions,
  ) => Adapter | Promise<Adapter>
  /** Tests hand in a machine for `service`, so no test runs systemctl or launchctl. */
  system?: ServerSystem
  /** Tests hand in a stand-in for Telegram's Bot API. */
  botFetch?: FetchLike
  botHistory?: (options: BotHistoryOptions) => Promise<BotHistoryReader>
  /** Tests hand in a stand-in for t.me's public pages, and a clock that never really waits. */
  webFetch?: WebFetch
  sleep?: (ms: number) => Promise<void>
  /** Tests hand in a stand-in for the model that ranks discovered posts by meaning. */
  postEmbedder?: OpenPostEmbedder
}

export type Adapter = MessengerAdapter & Pick<TelegramAdapter, "login"> & Partial<Pick<TelegramAdapter, "discovery">>

export interface CommandContext extends MessengerContext {
  sessionPath: string
  credentials: ReturnType<typeof apiCredentials>
  open: (credentials?: ApiCredentials) => Promise<Adapter>
  /** `open` for a profile that has logged in, with the error that says how to log in when it has not. */
  connect: () => Promise<Adapter>
  proxy: () => ReturnType<typeof resolveProxy>
  withTelegram: MessengerContext["withMessenger"]
}

/** The session is a login as good as a password: it, SQLite's sidecars and its folder are the owner's alone. */
const sessionFiles = (sessionPath: string) =>
  privateFiles({ files: withSqliteSidecars(sessionPath), dirs: [dirname(sessionPath)] })

/** What only Telegram has: app credentials, a session file, and how to log in. */
const telegramOf = (command: Command, base: BaseContext) => {
  const environment = environmentOf<Environment>(command)
  const { profile } = base.settings
  const sessionPath = sessionFile(profile, base.env)
  const credentials = apiCredentials({
    profile,
    env: base.env,
    warn: base.renderer.warn,
    ...(environment.keyring ? { keyring: environment.keyring } : {}),
  })
  const words = checkWords<Check>("tg", profile)
  const proxy = () =>
    resolveProxy(base.settings, {
      env: base.env,
      checks: words,
      ...(environment.keyring ? { keyring: environment.keyring } : {}),
    })
  const login = `\`tg ${asFirstWord(profile)}session start\``
  const setup = `\`tg ${asFirstWord(profile)}setup\``
  const desktop = "WireCat Desktop (Tools → Telegram → Manage)"

  const open = async (given?: ApiCredentials, connecting: ConnectOptions = {}): Promise<Adapter> => {
    const resolved = given ?? credentials.read()
    if (!resolved) {
      const loggedIn = existsSync(sessionPath)
      // serve's unit and a timer can start before the login unlocks the keyring: serve waits on this reason and
      // connects once the keyring opens, and `schedule exec` tries the run again on it.
      const background = command.name() === "serve" || base.env.WCTG_SCHEDULED !== undefined
      const temporary = loggedIn && background
      // Logging in again would register another device, and the same environment would lose it again.
      throw new CliError(
        temporary ? "provider_unavailable" : "authentication_error",
        loggedIn
          ? `no Telegram app credentials found for profile "${profile}", although it has logged in on this machine — ` +
              "the keyring is probably out of reach (cron, ssh, an MCP client that trims the environment: set " +
              `XDG_RUNTIME_DIR); \`tg ${asFirstWord(profile)}doctor\` shows it. Log in again only if they were removed`
          : `no Telegram app credentials for profile "${profile}" — run ${setup} in a local terminal first, or sign in from ${desktop}; agents: read \`tg skill show\``,
        temporary ? { reason: "credentials.unreachable" } : {},
      )
    }
    const options = { credentials: resolved, sessionPath, ...connecting }
    return environment.adapter
      ? await environment.adapter(options)
      : await (await import("../telegram/adapter.js")).TelegramAdapter.open({
          ...options,
          ...proxyOption(proxy()),
          diagnostic: (line) => base.streams.diagnostic(line),
          note: (line) => base.renderer.warn(line),
          verbose: base.settings.trace,
          login,
          checks: words,
        })
  }

  const connect = async (options: ConnectOptions = {}): Promise<Adapter> => {
    if (!environment.adapter && !existsSync(sessionPath)) {
      throw new CliError(
        "authentication_error",
        `no session for profile "${profile}" — run ${setup} in a local terminal, or sign in from ${desktop}`,
      )
    }
    return open(undefined, options)
  }

  return { environment, sessionPath, credentials, open, connect, proxy }
}

/** Shipped beside `dist/`; this file compiles to `dist/commands/context.js`. */
export const SKILL = new URL("../../skills/tg-cli/SKILL.md", import.meta.url)

/** Channels and supergroups number their own messages, so an id alone there names another message. */
const OWN_NUMBERING = ["channel", "supergroup", "gigagroup", "monoforum"]

export const TELEGRAM: Messenger = {
  app: TG,
  provider: "telegram",
  counterFields: ["views", "reactions", "comments"],
  name: "Telegram",
  resolveSettings,
  connect: (command, base, options) => telegramOf(command, base).connect(options),
  // Bots sign in on a personal profile and keep their own session, so a tg profile is never a bot alone.
  profileState: (profile, env) => (existsSync(sessionFile(profile, env)) ? "signed-in" : "signed-out"),
  chatArgument: "a chat: its title or part of it, its id, @username, or `me` for Saved Messages",
  groupSettings: GROUP_SETTINGS,
  mediaOptions: ["spoiler", "captionAbove", "fileName"],
  personalBots: true,
  pollQuiz: true,
  pollVoters: true,
  reactionsList: true,
  topicShow: true,
  forwardTopic: true,
  // mtcute's InputMedia.poll documents 5–600 seconds.
  pollCloseSeconds: [5, 600],
  inviteLinkUpdate: true,
  html: true,
  drafts: true,
  folderRules: true,
  chatMute: true,
  chatArchive: true,
  chatPin: true,
  chatMarkUnread: true,
  addsWithHistory: false,
  officialStats: true,
  serverSearch: true,
  knowsAccountAge: false,
  adminRights: ADMIN_RIGHTS,
  // Saved Messages is the chat with yourself, so its id is the account's.
  savedChatId: (account) => account.account,
  diagnose: async (command, base) => {
    const { sessionPath, credentials, proxy } = telegramOf(command, base)
    return {
      session: { path: sessionPath, exists: existsSync(sessionPath), files: sessionFiles(sessionPath) },
      proxy: proxyState(proxy),
      app_credentials: appCredentialsState(() => credentials.read(), base.env),
      // The one failure with no other symptom: a login made without these variables is invisible with them.
      keyring_moved_by_environment: isolated(base.env),
    }
  },
  // In Telegram a one-to-one chat's id is the other person's id.
  partnerOf: (chat) => (chat.kind === "dialog" ? chat.id : undefined),
  // Telegram names a deletion without its chat only where ids count per account. A chat stored by
  // its id alone has no kind yet, but `-100…` marks a channel's or a supergroup's.
  deletedWithoutChat: (chat) =>
    chat.kind !== "channel" &&
    !(chat.kind === "unknown" && chat.id.startsWith("-100")) &&
    !OWN_NUMBERING.includes(String(chat.providerMetadata?.chatType ?? "")),
  skill: SKILL,
  accountRemoval: TELEGRAM_REMOVAL,
}

export const forCommand = (command: Command): CommandContext => {
  const context = messengerContext(command, TELEGRAM)
  const { sessionPath, credentials, open, connect, proxy } = telegramOf(command, context)
  return {
    ...context,
    sessionPath,
    credentials,
    open,
    connect: () => connect(),
    proxy,
    withTelegram: context.withMessenger,
  }
}

/** Whether app credentials exist and where from — never the values. */
const appCredentialsState = (read: () => ApiCredentials | undefined, env: NodeJS.ProcessEnv): string => {
  try {
    if (!read()) return "missing"
    return env.WCTG_API_ID ? "from WCTG_API_ID and WCTG_API_HASH" : "stored"
  } catch {
    return "unreadable"
  }
}

export const proxyOption = (through: ReturnType<typeof resolveProxy>) => (through ? { proxy: through.proxy } : {})

/** The proxy in use without its password or secret, and whether the Bot API can follow it. */
const proxyState = (resolve: () => ReturnType<typeof resolveProxy>) => {
  try {
    const through = resolve()
    if (!through) return null
    return {
      url: proxyLabel(through.proxy),
      from: through.from,
      bot_api:
        through.proxy.kind === "mtproxy" ? "direct: an MTProxy carries only Telegram's own protocol" : "through it",
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
