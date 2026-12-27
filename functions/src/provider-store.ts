/**
 * A provider's chat models for one account (run contract §12.2): the providerModels callable's
 * body, shared with the HTTP API's seat fill (§15). The account's 24-hour cache in
 * users/{uid}/private/models[kind] when fresh, else the provider's own list fetched with the
 * account's default key (a list request, never a model call), matched to the catalog and cached.
 */
import { FieldPath, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { keyForTurn } from './keyring.js'
import { chatModels, fresh, listModelIds, type CatalogLike, type ProviderModel } from './provider-models.js'
import type { ProviderDef } from './providers.js'
import { findSecret } from './secrets.js'
import { PAYMENTS_PROFILE, keyMissing } from './payg.js'
import { paidKeyForCall, sealSecretValue } from './paidkey.js'

export async function providerModelsFor(db: Firestore, uid: string, p: ProviderDef, refresh = false): Promise<{ models: ProviderModel[]; cachedAt: number | undefined }> {
  const cacheRef = db.doc(`users/${uid}/private/models`)
  const cached = (await cacheRef.get()).get(new FieldPath(p.kind)) as { at?: number; models?: ProviderModel[] } | undefined
  if (!refresh && fresh(cached) && cached?.models) return { models: cached.models, cachedAt: cached.at }
  const label = findSecret(p.kind)?.label ?? `${p.name} key`
  const k = await keyForTurn(async (u) => (await db.doc(`users/${u}/private/secrets`).get()).data(), { uid, anonymous: false }, p.kind, label)
  let key = k.ok ? k.key : undefined
  // §16 B2: while PAYMENTS_PROFILE is on, a provider held only through the onebrowser profile lists
  // its models with the sealed key, opened for this one list request (no cap, no spend row: a list
  // is not a model call). The callers declare SEAL_PRIVATE_KEY only while the switch is on.
  if (!key && PAYMENTS_PROFILE) {
    const paid = await paidKeyForCall({ db, secret: sealSecretValue }, { uid, provider: p.id, stored: undefined, label, purpose: 'list' })
    if (!paid.ok) throw new HttpsError('failed-precondition', paid.why)
    key = paid.key
  }
  if (!key) throw new HttpsError('failed-precondition', k.ok ? keyMissing(p.kind, label) : k.message)
  const listed = await listModelIds(p, key)
  if (!listed.ok) throw new HttpsError('unavailable', listed.message)
  const catalog = ((await db.doc('system/catalog').get()).get('models') as CatalogLike[] | undefined) ?? []
  const models = chatModels(listed.ids, catalog, p.vendor)
  const at = Date.now()
  await cacheRef.set({ [p.kind]: { at, models } }, { mergeFields: [new FieldPath(p.kind)] })
  return { models, cachedAt: at }
}
