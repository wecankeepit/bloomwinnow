/**
 * The approved sites: other websites whose visitors may ask this council through their own page. Empty means none.
 * What each field does is said at `ClientSite` in clientsites.ts.
 */
import type { ClientSite } from './clientsites.js'

/** The approved sites, by name. The name is what a turn's `site` field and the counter document carry. */
export const SITES: Record<string, ClientSite> = {
  // example: {
  //   origins: ['https://www.example.com'],
  //   // A site whose own server asks proves itself with a secret it sends; this is that secret's sha256, in hex.
  //   keyHash: '',
  //   dailyCap: 100,
  //   visitorRuns: 100,
  //   maxCalls: 300,
  //   maxRunnerSeconds: 0,
  //   maxAttachBytes: 0,
  // },
}
