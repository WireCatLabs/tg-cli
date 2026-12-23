import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { CliError } from "@wirecat/cli-base"
import { type AccountRemoval, checkWords } from "@wirecat/cli-core"
import { resolveSettings } from "../app.js"
import { DiscoveryDb, discoveryPath } from "../discover/db.js"
import { APP, isolated, pathsFor, sessionFile, usesOwnersSession } from "../paths.js"
import type { Check } from "../telegram/adapter.js"
import { apiCredentials } from "../telegram/credentials.js"
import { resolveProxy } from "../telegram/proxy.js"

const SUFFIXES = ["", "-wal", "-shm"]

/** Telegram already ended this login: there is nothing left to log out of. */
export const alreadyEnded = (error: unknown) =>
  error instanceof CliError && ["login.revoked", "login.duplicated"].includes(String(error.details?.reason))

const logOut = async (profile: string, sessionPath: string, context: Parameters<AccountRemoval["signOut"]>[1]) => {
  const { env, keyring } = context
  const credentials = apiCredentials({ profile, env, ...(keyring ? { keyring } : {}) }).read()
  if (!credentials) return false
  const settings = resolveSettings({ profile }, { env })
  const through = resolveProxy(settings, {
    env,
    checks: checkWords<Check>("tg", profile),
    ...(keyring ? { keyring } : {}),
  })
  const { TelegramAdapter } = await import("../telegram/adapter.js")
  const adapter = await TelegramAdapter.open({ credentials, sessionPath, ...(through ? { proxy: through.proxy } : {}) })
  try {
    await adapter.logout()
    return true
  } catch (error) {
    if (alreadyEnded(error)) return true
    throw error
  } finally {
    await adapter.close().catch(() => {})
  }
}

export const TELEGRAM_REMOVAL: AccountRemoval = {
  signOut: async (profile, context) => {
    const sessionPath = sessionFile(profile, context.env)
    if (!existsSync(sessionPath)) return { revoked: null, removed: [] }
    if (usesOwnersSession(profile, context.env)) return { revoked: false, removed: [] }
    // A moved run never logs out at Telegram: a session file copied into its folders would still be the owner's login.
    const revoked = context.mayRevoke ? await logOut(profile, sessionPath, context) : false
    for (const suffix of SUFFIXES) rmSync(`${sessionPath}${suffix}`, { force: true })
    return { revoked, removed: ["the Telegram session"] }
  },
  secrets: (profile, { env }) => [
    {
      credentials: { configDir: pathsFor(env).config, service: APP, isolated: isolated(env), env },
      accounts: [`${profile}:api`, `proxy:profile:${profile}`],
    },
  ],
  sharedData: ({ account }, { env }) => {
    const path = discoveryPath(env)
    if (!existsSync(path)) return []
    const forget = async () => {
      const found = await DiscoveryDb.open(path)
      try {
        found.forgetAccount(account)
      } finally {
        found.close()
      }
    }
    return [{ path, forget }]
  },
  stateFiles: (profile, { env }) =>
    usesOwnersSession(profile, env) ? [] : [join(pathsFor(env).state, "bots", profile)],
}
