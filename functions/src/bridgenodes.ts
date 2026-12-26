
export const NODE_NAME = /^[a-z0-9-]{1,24}$/
/** The node a daemon that sends no name is. */
export const DEFAULT_NODE = 'mini'
/** The most machines paired to one owner. */
export const MAX_NODES = 4

export interface NodePair<T = unknown> {
  uid: string
  pairedAt?: T
}

export function nodesOf<T = unknown>(data: Record<string, unknown> | undefined): Record<string, NodePair<T>> {
  const out: Record<string, NodePair<T>> = {}
  const raw = data?.nodes
  if (raw && typeof raw === 'object') {
    for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
      const uid = (v as { uid?: unknown } | null)?.uid
      if (NODE_NAME.test(name) && typeof uid === 'string' && uid) out[name] = { uid, ...((v as { pairedAt?: T }).pairedAt !== undefined ? { pairedAt: (v as { pairedAt: T }).pairedAt } : {}) }
    }
    if (Object.keys(out).length) return out
  }
  const old = data?.bridgeUid
  if (typeof old === 'string' && old) out[DEFAULT_NODE] = { uid: old, ...(data?.pairedAt !== undefined ? { pairedAt: data.pairedAt as T } : {}) }
  return out
}

/** Whether any machine is paired (the readers' "paired"). */
export const anyNodePaired = (data: Record<string, unknown> | undefined): boolean => Object.keys(nodesOf(data)).length > 0

export function pairingDoc<T>(nodes: Record<string, NodePair<T>>, earliest: (a: T, b: T) => boolean): Record<string, unknown> {
  const uids: Record<string, string> = {}
  for (const [n, p] of Object.entries(nodes)) uids[p.uid] = n
  const mini = nodes[DEFAULT_NODE]
  const firsts = Object.values(nodes).map((p) => p.pairedAt).filter((x): x is T => x !== undefined)
  const first = mini?.pairedAt ?? firsts.reduce<T | undefined>((a, b) => (a === undefined || earliest(b, a) ? b : a), undefined)
  return { ...(mini ? { bridgeUid: mini.uid } : {}), ...(first !== undefined ? { pairedAt: first } : {}), nodes, uids }
}
