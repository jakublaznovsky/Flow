import type { Space } from './space'

/**
 * Connect two spaces in memory (tests): each message is delivered in a later microtask, both ways,
 * through the same `Peer` / `receive` API a network connection uses. Nothing crosses after
 * `disconnect`. `onMessage` is called once per message sent (to count them).
 */
export function connect(a: Space, b: Space, onMessage?: (docKey: string) => void): { disconnect(): void } {
  let open = true
  const link = (to: Space) => ({
    send(docKey: string, msg: Uint8Array) {
      if (!open) return
      onMessage?.(docKey)
      queueMicrotask(() => { if (open) to.receive(docKey, msg) })
    },
  })
  a.attach(link(b))
  b.attach(link(a))
  return {
    disconnect() {
      if (!open) return
      open = false
      a.detach()
      b.detach()
    },
  }
}
