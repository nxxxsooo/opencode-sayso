/**
 * Which new session's page a submitted session came from. The app makes a session for what is
 * typed on a page and puts its tab in the page's place, saying only which session it was. Only
 * that shape proves it: the page's tab gone, the session's where it was, every other tab as it
 * was. Speech is never given to a session on a guess.
 */
type TabSeen = { id: string; sessionId?: string | null }

export class Promotions {
  /** The page that was last on screen, and the tabs as they were with it. */
  private page: { id: string; tabs: TabSeen[] } | undefined

  /** What is on screen: a new session's page by its id, or something else. */
  showing(page: string | undefined, tabs: readonly TabSeen[]) {
    if (page) this.page = { id: page, tabs: tabs.map(({ id, sessionId }) => ({ id, sessionId })) }
    else if (tabs.some((tab) => tab.id === this.page?.id) || !this.replacement(tabs)) this.page = undefined
  }

  /** The page this session was made of, when its tab has taken the page's place. */
  submitted(sessionID: string, tabs: readonly TabSeen[]) {
    const page = this.page
    if (!page || this.replacement(tabs) !== sessionID) return undefined
    this.page = undefined
    return page.id
  }

  /** The session that was not open before and sits where the page was, nothing else having moved. */
  private replacement(tabs: readonly TabSeen[]) {
    const page = this.page
    if (!page || tabs.length !== page.tabs.length) return undefined
    const at = page.tabs.findIndex((tab) => tab.id === page.id)
    if (at < 0 || tabs.some((tab, index) => index !== at && tab.id !== page.tabs[index].id)) return undefined
    const made = tabs[at].sessionId
    return made && !page.tabs.some((tab) => tab.sessionId === made) ? made : undefined
  }
}
