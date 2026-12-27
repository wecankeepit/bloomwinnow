/**
 * Free tiers besides OpenRouter's that a run can be sent to by name (`provider`), for free seats that approved sites have carried by a harness (run contract §17).
 * They are no user's provider, so providers.ts, which the page and the settings read, doesn't list them. A keyless host still gets a header, because a run is told from
 * one on the system key by having a key.
 */
export const KEYLESS = 'keyless'
export const FREE_TIERS = {
  'kilo-free': {
    id: 'kilo-free',
    host: 'kilo.ai',
    name: 'Kilo free tier',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1', // keyless: 200 requests an hour per address, its free models only
    wires: ['chat'],
    auth: { header: 'X-Bloomwinnow-Free' },
  },
}
