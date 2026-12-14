import { type Configuration, settingsFor } from "@wirecat/cli-core"
import * as v from "valibot"
import { TG } from "./identity.js"
import { proxySetting } from "./proxy.js"

export { TG } from "./identity.js"

const paceSeconds = v.pipe(
  v.number("has to be a number of seconds from 0 to 600"),
  v.minValue(0, "has to be a number of seconds from 0 to 600"),
  v.maxValue(600, "has to be a number of seconds from 0 to 600"),
)
const dailyCap = v.pipe(
  v.number("has to be a whole number, 0 for no cap"),
  v.integer("has to be a whole number, 0 for no cap"),
  v.minValue(0, "has to be a whole number, 0 for no cap"),
)

export const CONFIG: Configuration = settingsFor(TG, {
  profile: {
    proxy: v.optional(proxySetting),
    discover_pace: v.optional(paceSeconds),
    discover_daily_cap: v.optional(dailyCap),
  },
})
export const { resolveSettings, configuredProfiles, changeSetting } = CONFIG
