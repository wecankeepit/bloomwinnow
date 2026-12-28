export const EEA_ZONE = /^(Europe\/|Atlantic\/(Reykjavik|Canary|Madeira|Azores)|Arctic\/Longyearbyen|Asia\/(Nicosia|Famagusta)|Africa\/Ceuta|America\/(Cayenne|Martinique|Guadeloupe|Marigot)|Indian\/(Reunion|Mayotte))/

export function inEurope(): boolean {
  try {
    return EEA_ZONE.test(Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return false
  }
}
