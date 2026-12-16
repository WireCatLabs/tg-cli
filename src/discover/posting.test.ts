import { describe, expect, it } from "vitest"
import { postingOf } from "./posting.js"

const group = (description: string | null, pinned: string | null = null) =>
  postingOf({ kind: "group", description, pinned })

describe("whether a stranger may post in a chat", () => {
  it.each([
    ["Реклама запрещена!", "Реклама запрещена"],
    ["Чат без рекламы и спама", "без рекламы"],
    ["Бан за рекламу без предупреждения", "Бан за рекламу"],
    ["За самопиар — бан", "самопиар — бан"],
    ["Реклама только через админа", "Реклама только через админа"],
    ["По вопросам рекламы: @someone", "По вопросам рекламы"],
    ["Прайс на размещение в закрепе", "Прайс"],
    ["No promo, no ads.", "No promo"],
    ["Self-promotion is not allowed here", "Self-promotion is not allowed"],
    ["Продажа и реклама запрещены", "Продажа и реклама запрещены"],
  ])("%s is restricted", (description, phrase) => {
    expect(group(description)).toEqual({ posting: "restricted", rule: `«${phrase}» in the description` })
  })

  it.each([
    ["Самопиар разрешен по пятницам", "Самопиар разрешен"],
    ["Пиар по пятницам, в остальные дни только по теме", "Пиар по пятницам"],
    ["Можно рассказать о себе и своём проекте", "Можно рассказать о себе"],
    ["Self-promo is welcome", "Self-promo is welcome"],
  ])("%s is allowed", (description, phrase) => {
    expect(group(description)).toEqual({ posting: "allowed", rule: `«${phrase}» in the description` })
  })

  it("says nothing when the rules say nothing, and silence is not permission", () => {
    expect(group("Чат дизайнеров Валенсии. Без спама, пожалуйста")).toEqual({ posting: "unknown", rule: null })
    expect(group(null)).toEqual({ posting: "unknown", rule: null })
  })

  it("does not read a word inside another word or a rule that is lifted", () => {
    expect(group("Новости банков и финансов. Реклама банка — в закрепе").posting).not.toBe("allowed")
    expect(group("Реклама не запрещена").posting).toBe("unknown")
    expect(group("Обсуждаем рекламные кампании и таргет").posting).toBe("unknown")
  })

  it("a rule against ads outweighs one that allows something, wherever it is", () => {
    expect(group("Самопиар разрешен по пятницам", "Реклама только через админа @admin")).toEqual({
      posting: "restricted",
      rule: "«Реклама только через админа» in the pinned message",
    })
    expect(group(null, "Можно рекламировать свои проекты в треде").posting).toBe("allowed")
  })

  it("a channel takes posts from its admins only", () => {
    expect(postingOf({ kind: "channel", description: "Про дизайн", pinned: null })).toEqual({
      posting: "restricted",
      rule: "a channel: only its admins post",
    })
    expect(postingOf({ kind: "channel", description: "Реклама: @sales_manager", pinned: null }).rule).toBe(
      "«Реклама: @sales_manager» in the description",
    )
    expect(postingOf({ kind: "unknown", description: null, pinned: null }).posting).toBe("unknown")
  })
})
