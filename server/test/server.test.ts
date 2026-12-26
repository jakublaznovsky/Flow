import * as Automerge from '@automerge/automerge'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { decode, encode, fromBase64, secretHash, toBase64, type Frame } from '../../src/sync/protocol'
import { Space } from '../../src/sync/space'
import { MemoryDocStorage } from '../../src/sync/storage'

const BASE = 'https://flow.test'
let ipCounter = 0
/** Each test uses its own client IP so the POST /spaces rate limit only bites where tested. */
const freshIp = () => `203.0.113.${++ipCounter}`

/** Time limit of the tests with documents of several MB: above the waits in them, which Vitest's 5 s would cut short. */
const BIG_DOC_MS = 60_000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

function post(path: string, body: unknown, ip = freshIp()): Promise<Response> {
  return exports.default.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

async function createSpace(secret: string): Promise<string> {
  const res = await post('/spaces', { secretHash: await secretHash(secret) })
  expect(res.status).toBe(201)
  const { spaceId } = await res.json<{ spaceId: string }>()
  return spaceId
}

/** Incompressible bytes (getRandomValues fills at most 64 KiB per call). */
function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536))
  return out
}

const stubOf = (spaceId: string) => env.SPACES.get(env.SPACES.idFromName(spaceId))

/** A deterministic first change shared by every client (like the app's per-path genesis). */
function genesisBytes(): Uint8Array {
  const doc = Automerge.change(Automerge.init<Record<string, unknown>>({ actor: 'aa'.repeat(16) }), { time: 0 }, (d) => {
    d.items = []
  })
  return Automerge.save(doc)
}

/** A raw socket plus a minimal Automerge peer (one sync state per doc). */
class Client {
  readonly frames: Frame[] = []
  readonly docs = new Map<string, Automerge.Doc<Record<string, unknown>>>()
  private readonly states = new Map<string, Automerge.SyncState>()
  closed = false
  closeCode = 0

  constructor(readonly ws: WebSocket) {
    ws.addEventListener('message', (e) => {
      const f = decode(e.data)
      if (!f) return
      this.frames.push(f)
      if (f.t === 'sync') this.receive(f.doc, fromBase64(f.msg)!)
    })
    ws.addEventListener('close', (e) => {
      this.closed = true
      this.closeCode = e.code
    })
  }

  static async open(spaceId: string): Promise<Client> {
    const res = await exports.default.fetch(`${BASE}/sync/${spaceId}`, { headers: { Upgrade: 'websocket' } })
    expect(res.status).toBe(101)
    const ws = res.webSocket!
    ws.accept()
    return new Client(ws)
  }

  static async joined(spaceId: string, secret: string): Promise<Client> {
    const c = await Client.open(spaceId)
    expect(await c.hello(secret)).toEqual({ t: 'ok' })
    return c
  }

  sendRaw(text: string | ArrayBuffer): void {
    this.ws.send(text)
  }

  async hello(secret: string, schema = 1): Promise<Frame> {
    this.sendRaw(encode({ t: 'hello', secret, schema }))
    await until(() => this.frames.some((f) => f.t === 'ok' || f.t === 'denied'), 'hello answer')
    return this.frames.find((f) => f.t === 'ok' || f.t === 'denied')!
  }

  change(doc: string, fn: (d: Record<string, unknown>) => void): void {
    const old = this.docs.get(doc) ?? Automerge.load<Record<string, unknown>>(genesisBytes())
    this.docs.set(doc, Automerge.change(old, fn))
    this.sendFor(doc)
  }

  private receive(doc: string, msg: Uint8Array): void {
    const old = this.docs.get(doc) ?? Automerge.init<Record<string, unknown>>()
    const [next, state] = Automerge.receiveSyncMessage(old, this.states.get(doc) ?? Automerge.initSyncState(), msg)
    this.docs.set(doc, next)
    this.states.set(doc, state)
    this.sendFor(doc)
  }

  private sendFor(doc: string): void {
    const [state, msg] = Automerge.generateSyncMessage(this.docs.get(doc)!, this.states.get(doc) ?? Automerge.initSyncState())
    this.states.set(doc, state)
    if (msg) this.sendRaw(encode({ t: 'sync', doc, msg: toBase64(msg) }))
  }

  /**
   * The entries of `doc` this peer has. A document appears in `docs` before its content: the first
   * sync message only announces the sender's heads, the changes come in a later one.
   */
  items(doc: string): unknown[] {
    return (this.docs.get(doc)?.items as unknown[] | undefined) ?? []
  }

  close(): void {
    this.ws.close(1000, 'bye')
  }
}

describe('POST /spaces', () => {
  it('creates a space with a random 22-char base64url id', async () => {
    const a = await createSpace('s1')
    const b = await createSpace('s1')
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(b).not.toBe(a)
  })

  it('rejects a body without a SHA-256 hex hash', async () => {
    expect((await post('/spaces', { secretHash: 'short' })).status).toBe(400)
    expect((await post('/spaces', 'not json')).status).toBe(400)
    expect((await post('/spaces', {})).status).toBe(400)
  })

  it('rate-limits creation per IP (5 per minute)', async () => {
    const ip = freshIp()
    const body = { secretHash: await secretHash('x') }
    for (let i = 0; i < 5; i++) expect((await post('/spaces', body, ip)).status).toBe(201)
    expect((await post('/spaces', body, ip)).status).toBe(429)
    expect((await post('/spaces', body, freshIp())).status).toBe(201)
  })

  it('rejects bodies over 1 KB with 413 (declared or streamed)', async () => {
    const big = JSON.stringify({ secretHash: await secretHash('x'), pad: 'p'.repeat(2000) })
    expect((await post('/spaces', big)).status).toBe(413)
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 4; i++) c.enqueue(new TextEncoder().encode('x'.repeat(400)))
        c.close()
      },
    })
    const res = await exports.default.fetch(`${BASE}/spaces`, { method: 'POST', headers: { 'CF-Connecting-IP': freshIp() }, body: stream })
    expect(res.status).toBe(413)
    const rot = await post('/spaces/AAAAAAAAAAAAAAAAAAAAAA/rotate', big)
    expect(rot.status).toBe(413)
  })

  it('answers CORS preflight', async () => {
    const res = await exports.default.fetch(`${BASE}/spaces`, { method: 'OPTIONS', headers: { Origin: 'tauri://localhost' } })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })
})

describe('hello', () => {
  it('accepts the right secret', async () => {
    const id = await createSpace('right')
    const c = await Client.open(id)
    expect(await c.hello('right')).toEqual({ t: 'ok' })
    c.close()
  })

  it('denies a wrong secret and closes', async () => {
    const id = await createSpace('right')
    const c = await Client.open(id)
    expect(await c.hello('wrong')).toEqual({ t: 'denied', reason: 'secret' })
    await until(() => c.closed, 'close')
  })

  it('denies a schema newer than the server knows', async () => {
    const id = await createSpace('right')
    const c = await Client.open(id)
    expect(await c.hello('right', 2)).toEqual({ t: 'denied', reason: 'schema' })
    await until(() => c.closed, 'close')
  })

  it('denies an unknown space', async () => {
    const c = await Client.open('AAAAAAAAAAAAAAAAAAAAAA')
    expect(await c.hello('any')).toEqual({ t: 'denied', reason: 'unknown-space' })
    await until(() => c.closed, 'close')
  })

  it('closes a socket whose hello carries an over-long secret', async () => {
    const id = await createSpace('right')
    const c = await Client.open(id)
    c.sendRaw(JSON.stringify({ t: 'hello', secret: 'x'.repeat(257), schema: 1 }))
    await until(() => c.closed, 'close')
    expect(c.frames).toEqual([])
  })

  it('closes a socket whose first frame is not a hello', async () => {
    const id = await createSpace('right')
    const c = await Client.open(id)
    c.sendRaw(encode({ t: 'sync', doc: 'index', msg: toBase64(new Uint8Array([1])) }))
    await until(() => c.closed, 'close')
    expect(c.frames).toEqual([])
  })

  it('refuses a malformed WebSocket path', async () => {
    const res = await exports.default.fetch(`${BASE}/sync/short`, { headers: { Upgrade: 'websocket' } })
    expect(res.status).toBe(404)
    const plain = await exports.default.fetch(`${BASE}/sync/AAAAAAAAAAAAAAAAAAAAAA`)
    expect(plain.status).toBe(426)
  })
})

describe('sync', () => {
  it('relays a doc from one socket to another and keeps it after the object is evicted', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    const b = await Client.joined(id, 'k')

    a.change('f:inbox.md', (d) => { (d.items as unknown[]).push('from a') })
    await until(() => JSON.stringify(b.docs.get('f:inbox.md')?.items) === '["from a"]', 'b gets a\'s doc')

    await evictDurableObject(stubOf(id)) // hibernates the sockets; in-memory sync states are lost

    a.change('f:inbox.md', (d) => { (d.items as unknown[]).push('after wake') })
    await until(() => (b.docs.get('f:inbox.md')?.items as unknown[] | undefined)?.length === 2, 'b gets the change after wake')

    b.change('f:inbox.md', (d) => { (d.items as unknown[]).push('from b') })
    await until(() => (a.docs.get('f:inbox.md')?.items as unknown[] | undefined)?.length === 3, 'a gets b\'s change')

    a.close()
    b.close()
    await evictDurableObject(stubOf(id), { webSockets: 'close' })

    const c = await Client.joined(id, 'k') // the server announces every stored doc
    await until(() => (c.docs.get('f:inbox.md')?.items as unknown[] | undefined)?.length === 3, 'a new socket catches up from storage')
    expect(c.docs.get('f:inbox.md')!.items).toEqual(expect.arrayContaining(['from a', 'after wake', 'from b']))
    c.close()
  })

  it('announces the index last after ok, whatever the keys sort as', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    for (const doc of ['f:a.md', 'index', 'zz']) a.change(doc, (d) => { d.x = doc })
    const stored = (k: string) => a.frames.some((f) => f.t === 'sync' && f.doc === k
      && JSON.stringify([...Automerge.decodeSyncMessage(fromBase64(f.msg)!).heads].sort()) === JSON.stringify([...Automerge.getHeads(a.docs.get(k)!)].sort()))
    await until(() => ['f:a.md', 'index', 'zz'].every(stored), 'the server reports having each doc')
    a.close()
    const b = await Client.joined(id, 'k')
    await until(() => b.frames.filter((f) => f.t === 'sync').length >= 3, 'announcement')
    const announced = b.frames.filter((f): f is Extract<Frame, { t: 'sync' }> => f.t === 'sync').slice(0, 3).map((f) => f.doc)
    expect(announced).toHaveLength(3)
    expect(announced[2]).toBe('index')
    expect(new Set(announced)).toEqual(new Set(['f:a.md', 'index', 'zz']))
    b.close()
  })

  it('merges two clients that created the same doc from the shared genesis', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    a.change('f:days/2026-12-07.md', (d) => { (d.items as unknown[]).push('a') })
    const b = await Client.joined(id, 'k')
    await until(() => (b.docs.get('f:days/2026-12-07.md')?.items as unknown[] | undefined)?.length === 1, 'b catches up')
    b.change('f:days/2026-12-07.md', (d) => { (d.items as unknown[]).push('b') })
    await until(() => (a.docs.get('f:days/2026-12-07.md')?.items as unknown[] | undefined)?.length === 2, 'a merges')
    a.close()
    b.close()
  })

  it('stores docs larger than one SQLite row (chunked) and reloads them', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    const blob = randomBytes(3 * 1024 * 1024)
    a.change('f:notes.md', (d) => { d.blob = blob })
    const b = await Client.joined(id, 'k')
    await until(() => b.docs.get('f:notes.md')?.blob instanceof Uint8Array, 'b gets the 3 MB doc', 15000)
    a.close()
    b.close()
    await evictDurableObject(stubOf(id), { webSockets: 'close' })
    const c = await Client.joined(id, 'k')
    await until(() => c.docs.get('f:notes.md')?.blob instanceof Uint8Array, 'reloaded after eviction', 15000)
    expect((c.docs.get('f:notes.md')!.blob as Uint8Array).length).toBe(blob.length)
    c.close()
  }, BIG_DOC_MS)

  it('refuses a doc over 5 MB: not stored, not relayed', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    const b = await Client.joined(id, 'k')
    const big = randomBytes(6 * 1024 * 1024)
    a.change('f:notes.md', (d) => { d.blob = big })
    await until(() => a.frames.some((f) => f.t === 'refused'), 'refused', 20000)
    expect(a.frames.find((f) => f.t === 'refused')).toEqual({ t: 'refused', doc: 'f:notes.md', reason: 'too-large' })
    a.change('f:inbox.md', (d) => { (d.items as unknown[]).push('small') })
    await until(() => b.docs.has('f:inbox.md'), 'b gets a small doc')
    expect(b.docs.has('f:notes.md')).toBe(false)
    a.close()
    b.close()
    const c = await Client.joined(id, 'k')
    await until(() => c.docs.has('f:inbox.md'), 'c catches up')
    expect(c.docs.has('f:notes.md')).toBe(false)
    c.close()
  }, BIG_DOC_MS)

  it('skips a stored doc that does not load and keeps serving the others', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    a.change('f:inbox.md', (d) => { (d.items as unknown[]).push('good') })
    a.change('f:notes.md', (d) => { (d.items as unknown[]).push('soon corrupt') })
    const b = await Client.joined(id, 'k')
    await until(() => b.items('f:inbox.md').length === 1 && b.items('f:notes.md').length === 1, 'b gets both')
    a.close()
    b.close()
    const stub = stubOf(id)
    await runInDurableObject(stub, (_obj, state) => {
      state.storage.sql.exec('UPDATE docs SET bytes = ? WHERE key = ?', new Uint8Array([1, 2, 3, 4]), 'f:notes.md')
    })
    await evictDurableObject(stub, { webSockets: 'close' })
    const c = await Client.joined(id, 'k')
    await until(() => c.items('f:inbox.md').length === 1, 'c gets the good doc')
    expect(c.docs.has('f:notes.md')).toBe(false)
    c.change('f:notes.md', (d) => { (d.items as unknown[]).push('ignored') }) // not accepted, not overwritten
    c.change('f:inbox.md', (d) => { (d.items as unknown[]).push('still syncing') })
    const d = await Client.joined(id, 'k')
    await until(() => d.items('f:inbox.md').length === 2, 'd gets the edit')
    expect(d.docs.has('f:notes.md')).toBe(false)
    const stored = await runInDurableObject(stub, (_obj, state) =>
      [...new Uint8Array(state.storage.sql.exec<{ bytes: ArrayBuffer }>('SELECT bytes FROM docs WHERE key = ?', 'f:notes.md').one().bytes)])
    expect(stored).toEqual([1, 2, 3, 4])
    c.close()
    d.close()
  })

  it('ignores malformed frames after hello', async () => {
    const id = await createSpace('k')
    const a = await Client.joined(id, 'k')
    const b = await Client.joined(id, 'k')
    a.sendRaw('not json')
    a.sendRaw(new Uint8Array([1, 2, 3]).buffer)
    a.sendRaw(encode({ t: 'sync', doc: 'f:inbox.md', msg: toBase64(new Uint8Array([9, 9, 9])) })) // not a sync message
    a.sendRaw(encode({ t: 'hello', secret: 'k', schema: 1 })) // a second hello is ignored
    a.change('f:inbox.md', (d) => { (d.items as unknown[]).push('still works') })
    await until(() => b.docs.has('f:inbox.md'), 'b gets the doc')
    expect(a.closed).toBe(false)
    a.close()
    b.close()
  })

  it('syncs real Flow spaces through the server', async () => {
    const id = await createSpace('k')
    const inbox = '---\nitems:\n  - id: i1\n    text: Look into Spanish podcasts\n    created: 2026-11-03\n---\n'
    const attach = async (space: Space) => {
      const res = await exports.default.fetch(`${BASE}/sync/${id}`, { headers: { Upgrade: 'websocket' } })
      const ws = res.webSocket!
      ws.accept()
      ws.addEventListener('message', (e) => {
        const f = decode(e.data)
        if (f?.t === 'ok') space.attach({ send: (doc, msg) => ws.send(encode({ t: 'sync', doc, msg: toBase64(msg) })) })
        if (f?.t === 'sync') space.receive(f.doc, fromBase64(f.msg)!)
      })
      ws.send(encode({ t: 'hello', secret: 'k', schema: 1 }))
      return ws
    }
    const a = await Space.open(id, new MemoryDocStorage())
    const b = await Space.open(id, new MemoryDocStorage())
    const wa = await attach(a)
    a.setText('inbox.md', null, inbox)
    const wb = await attach(b)
    await until(() => b.text('inbox.md') === inbox, 'b renders a\'s inbox')
    const edited = inbox.replace('Spanish', 'Italian')
    b.setText('inbox.md', inbox, edited)
    await until(() => a.text('inbox.md') === edited, 'a gets b\'s edit')
    wa.close()
    wb.close()
    await a.close()
    await b.close()
  })
})

describe('POST /spaces/:id/rotate', () => {
  it('replaces the secret: the old one is denied, the new one accepted', async () => {
    const id = await createSpace('old')
    const live = await Client.joined(id, 'old')
    const res = await post(`/spaces/${id}/rotate`, { secret: 'old', newSecretHash: await secretHash('new') })
    expect(res.status).toBe(204)
    await until(() => live.closed, 'sockets on the old secret are closed')
    const o = await Client.open(id)
    expect(await o.hello('old')).toEqual({ t: 'denied', reason: 'secret' })
    const n = await Client.open(id)
    expect(await n.hello('new')).toEqual({ t: 'ok' })
    n.close()
  })

  it('rejects a wrong secret, an unknown space and a bad body', async () => {
    const id = await createSpace('old')
    const hash = await secretHash('new')
    expect((await post(`/spaces/${id}/rotate`, { secret: 'nope', newSecretHash: hash })).status).toBe(403)
    expect((await post('/spaces/AAAAAAAAAAAAAAAAAAAAAA/rotate', { secret: 'old', newSecretHash: hash })).status).toBe(403)
    expect((await post(`/spaces/${id}/rotate`, { secret: 'old', newSecretHash: 'x' })).status).toBe(400)
    const c = await Client.open(id)
    expect(await c.hello('old')).toEqual({ t: 'ok' })
    c.close()
  })
})

describe('GET /privacy', () => {
  it('serves the policy as HTML', async () => {
    const res = await exports.default.fetch(`${BASE}/privacy`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/html/)
    const html = await res.text()
    expect(html).toContain('Privacy')
    expect(html).toContain('<h1>')
    expect(html).toContain('Contact: &lt;owner e-mail to be added before release&gt;')
  })

  it('answers 404 elsewhere', async () => {
    expect((await exports.default.fetch(`${BASE}/nope`)).status).toBe(404)
  })
})
