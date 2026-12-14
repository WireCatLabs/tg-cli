import { isCliError } from "@wirecat/cli-base"
import type { FloodMemory } from "@wirecat/cli-core"
import type { DiscoveryDb } from "./db.js"
import type { Pacer } from "./web.js"

/** The operation a discovery wait is kept under in the profile's flood memory, which `tg flood` lists and clears. */
export const FLOOD_OPERATION = "discover"

/**
 * A longer wait stops the run: reports of `resolveUsername` show a run of short waits followed by waits of 12–22 hours
 * on one account (tg_content_factory #464), so asking again after a long one only makes the next one longer.
 */
export const LONGEST_WAIT_MS = 60_000

export class DiscoveryStopped extends Error {
  constructor(
    readonly reason: "flood_wait" | "daily_cap",
    message: string,
    readonly resumeAt?: string,
  ) {
    super(message)
    this.name = "DiscoveryStopped"
  }
}

const retryAfter = (error: unknown): number | undefined => {
  if (!isCliError(error) || error.code !== "rate_limited") return undefined
  const wait = Number(error.details.retry_after_ms)
  return Number.isFinite(wait) && wait > 0 ? wait : undefined
}

/**
 * Every call discovery makes to Telegram, one at a time and paced: a soft daily cap counted per account, a wait up to
 * a minute sat out once, a longer one remembered and the run ended. Never another account, never another address.
 */
export class CallBudget {
  calls = 0

  constructor(
    private readonly options: {
      db: DiscoveryDb
      account: string
      /** 0: no cap. */
      dailyCap: number
      pacer: Pacer
      flood: FloodMemory
      sleep: (ms: number) => Promise<void>
    },
  ) {}

  /** The wait a run before this one was told to sit out, if it is still in force. */
  owed(): string | undefined {
    return this.options.flood.owed(FLOOD_OPERATION)?.until
  }

  #refuseOverCap(): void {
    const { db, account, dailyCap } = this.options
    if (dailyCap > 0 && db.callsToday(account) >= dailyCap) {
      const tomorrow = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`)
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
      throw new DiscoveryStopped(
        "daily_cap",
        `this account made ${dailyCap} discovery calls today, the daily cap; ` +
          "raise it with `config set discover_daily_cap <n>` (0: no cap)",
        tomorrow.toISOString(),
      )
    }
  }

  async call<T>(work: () => Promise<T>): Promise<T> {
    const owed = this.owed()
    if (owed) throw new DiscoveryStopped("flood_wait", `Telegram asked this account to wait until ${owed}`, owed)
    this.#refuseOverCap()
    await this.options.pacer.wait()
    this.options.db.callsToday(this.options.account, 1)
    this.calls++
    try {
      return await work()
    } catch (error) {
      const wait = retryAfter(error)
      if (wait === undefined) throw error
      if (wait <= LONGEST_WAIT_MS) {
        await this.options.sleep(wait)
        this.options.db.callsToday(this.options.account, 1)
        this.calls++
        try {
          return await work()
        } catch (again) {
          const second = retryAfter(again)
          if (second === undefined) throw again
          throw this.#stop(second)
        }
      }
      throw this.#stop(wait)
    }
  }

  #stop(waitMs: number): DiscoveryStopped {
    const kept = this.options.flood.remember({ operation: FLOOD_OPERATION, waitMs, providerError: "FLOOD_WAIT" })
    return new DiscoveryStopped(
      "flood_wait",
      `Telegram asked this account to wait ${Math.ceil(waitMs / 1000)} s; discovery stopped and can resume at ${kept.until}`,
      kept.until,
    )
  }
}
