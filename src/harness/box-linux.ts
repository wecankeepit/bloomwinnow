/**
 * The worker in which a harness runs (run contract §19, `box.ts`). Everything the harness starts runs here, so first everything goes that reaches past it: what this address keeps
 * in the browser, other threads, and the network but for the page's own answers. Its response header (firebase.json) allows no connection either.
 */
import { serveSandbox } from '@lifo-sh/core'
import { fetchOver } from './box-wire'

const GONE = ['indexedDB', 'caches', 'BroadcastChannel', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'XMLHttpRequest', 'Worker', 'SharedWorker', 'importScripts']
for (const name of GONE) for (let o: object | null = self; o; o = Object.getPrototypeOf(o)) delete (o as Record<string, unknown>)[name]
for (const name of ['storage', 'serviceWorker', 'locks']) delete (Object.getPrototypeOf(navigator) as Record<string, unknown>)[name]

self.addEventListener('message', function first(e: MessageEvent) {
  if (!e.data?.fetchPort) return
  e.stopImmediatePropagation()
  self.removeEventListener('message', first)
  self.fetch = fetchOver(e.data.fetchPort as MessagePort)
})
serveSandbox(self as unknown as Parameters<typeof serveSandbox>[0])
