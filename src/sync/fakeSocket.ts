import { decode, encode, fromBase64, toBase64, type Frame } from './protocol'
import type { Space } from './space'

/** Tests only. A WebSocket stand-in driven by the test (the "server" side calls `open`, `deliver`, `drop`). */
export class FakeSocket {
  static all: FakeSocket[] = []
  readonly url: string
  readyState = 0
  readonly sent: Frame[] = []
  closedWith: number | null = null
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  /** Set by `serve`: frames the client sends go here. */
  server: ((f: Frame) => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }

  send(data: string) {
    if (this.readyState !== 1) throw new Error('not open')
    const f = decode(data)!
    this.sent.push(f)
    this.server?.(f)
  }

  close(code = 1000) {
    this.readyState = 3
    this.closedWith = code
  }

  open() {
    this.readyState = 1
    this.onopen?.({})
  }

  deliver(f: Frame) {
    this.onmessage?.({ data: encode(f) })
  }

  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

/** Let queued microtasks (the fake server's deliveries) run. */
export async function drain() {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

/**
 * Serve `socket` from `server` (a Space standing in for the Durable Object): answers hello with ok,
 * then relays sync frames both ways in later microtasks, like the real server.
 */
export function serve(socket: FakeSocket, server: Space, onFrame?: (f: Frame) => boolean) {
  socket.server = (f) => {
    if (onFrame && !onFrame(f)) return
    if (f.t === 'hello') {
      queueMicrotask(() => {
        socket.deliver({ t: 'ok' })
        server.attach({ send: (doc, msg) => queueMicrotask(() => { if (socket.readyState === 1) socket.deliver({ t: 'sync', doc, msg: toBase64(msg) }) }) })
      })
    } else if (f.t === 'sync') {
      queueMicrotask(() => server.receive(f.doc, fromBase64(f.msg)!))
    }
  }
  socket.open()
}
