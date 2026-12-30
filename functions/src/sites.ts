/**
 * The approved sites: other websites whose visitors may ask this council through their own page.
 * What each field does is said at `ClientSite` in clientsites.ts.
 */
import type { ClientSite } from './clientsites.js'

/** The approved sites, by name. The name is what a turn's `site` field and the counter document carry. */
export const SITES: Record<string, ClientSite> = {
  // The prompt box at the foot of the page (box/), whose own function asks for all its visitors. No page is served at this address. Without a
  // `keyHash` anybody who sends the address can use up the box's free runs of the day, and nothing more. To prevent that, put here the SHA-256, in
  // hex, of the key that siteKey() in box/wikiware/free.js makes from the box's BOX_SEAL.
  box: {
    origins: ['https://box.your-project-id.web.app'],
    dailyCap: 100,
    visitorRuns: 100,
    maxCalls: 200,
    maxRunnerSeconds: 0,
    maxAttachBytes: 0,
  },
  // Another website goes here the same way, with its own address in `origins`. If its visitors should also be able to ask their own subscriptions,
  // through the window /ask-for.html, its address goes in ASK_SITES (src/ask/protocol.ts) too.
}

/** Sites without a run of ours: their visitors use their own share of free AI in their browser, or their own accounts, and nothing at this server. A name, and its addresses. */
export const VISITORS_OWN: Record<string, readonly string[]> = {}
