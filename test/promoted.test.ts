import { describe, expect, test } from "bun:test"

import { Promotions } from "../gui/promoted"

const draft = { id: "draft_1" }
const other = { id: "ses_old", sessionId: "ses_old" }
const made = { id: "ses_new", sessionId: "ses_new" }

describe("a new session's page that was typed on and sent", () => {
  test("is known to have become the session it was sent to", () => {
    const pages = new Promotions()
    pages.showing("draft_1", [other, draft])
    // The app has put the session's tab in the page's place before it says so.
    expect(pages.submitted("ses_new", [other, made])).toBe("draft_1")
    expect(pages.submitted("ses_new", [other, made])).toBeUndefined()
  })

  test("is not taken for a session that was open before, or while the page is still there", () => {
    const pages = new Promotions()
    pages.showing("draft_1", [other, draft])
    expect(pages.submitted("ses_old", [other])).toBeUndefined()
    expect(pages.submitted("ses_new", [other, draft, made])).toBeUndefined()
    // Another screen is looked at, the page still open: it was not sent.
    pages.showing(undefined, [other, draft])
    expect(pages.submitted("ses_new", [other, made])).toBeUndefined()
  })

  test("is not taken for a session with no tab, submitted after the page was closed", () => {
    const pages = new Promotions()
    pages.showing("draft_1", [other, draft])
    expect(pages.submitted("ses_elsewhere", [other])).toBeUndefined()
  })

  test("is not taken for a session opened after the page was closed, though its tab is where the page's was", () => {
    const pages = new Promotions()
    pages.showing("draft_1", [other, draft])
    pages.showing(undefined, [other])
    expect(pages.submitted("ses_new", [other, made])).toBeUndefined()
  })

  test("is not taken for a session whose tab is elsewhere", () => {
    const pages = new Promotions()
    pages.showing("draft_1", [draft, other])
    expect(pages.submitted("ses_new", [other, made])).toBeUndefined()
  })
})
