import { afterEach, expect, it, vi } from 'vitest'
import { MemoryFileStore } from '../storage/fileStore'
import { MemorySettings } from '../ui/settings'
import { deviceHost, type AppApi, type ScanApi } from './deviceHost'

const LOG = 'flow-issues.log'
const NO_MODULE = 'The Google Barcode Scanner Module is not available. You must install it first using the installGoogleBarcodeScannerModule method.'

function setup(scan: ScanApi['scan'] = async () => ({ barcodes: [] })) {
  const listeners = new Map<string, Set<() => void>>()
  const app = {
    addListener: async (name: string, cb: () => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(cb)
      return { remove: async () => { listeners.get(name)!.delete(cb) } }
    },
    minimizeApp: vi.fn(async () => {}),
  }
  const scanner = { scan: vi.fn(scan), installGoogleBarcodeScannerModule: vi.fn(async () => {}) }
  const local = new MemoryFileStore()
  const bars = { setStyle: vi.fn(async (_: { style: string }) => {}) }
  const host = deviceHost(new MemorySettings(), { app: app as unknown as AppApi, scanner: scanner as unknown as ScanApi, bars, local })
  const fire = (name: string) => listeners.get(name)?.forEach((cb) => cb())
  return { host, app, scanner, bars, local, fire }
}

const reject = (message: string) => async () => { throw new Error(message) }
const settle = () => new Promise((resolve) => setTimeout(resolve))

it('asks the newest back handler first and minimises the app only when none took it', async () => {
  const { host, app, fire } = setup()
  const first = vi.fn(() => true)
  const second = vi.fn(() => true)
  host.onBack(first)
  const off = host.onBack(second)
  fire('backButton')
  expect(second).toHaveBeenCalledTimes(1)
  expect(first).not.toHaveBeenCalled()
  off()
  fire('backButton')
  expect(first).toHaveBeenCalledTimes(1)
  expect(app.minimizeApp).not.toHaveBeenCalled()
  first.mockReturnValue(false)
  fire('backButton')
  expect(app.minimizeApp).toHaveBeenCalledTimes(1)
})

it('reports pause and resume until unsubscribed', async () => {
  const { host, fire } = setup()
  const pause = vi.fn()
  const resume = vi.fn()
  const offPause = host.onPause(pause)
  host.onResume(resume)
  await settle()
  fire('pause')
  expect(pause).toHaveBeenCalledTimes(1)
  expect(resume).not.toHaveBeenCalled()
  fire('resume')
  expect(resume).toHaveBeenCalledTimes(1)
  offPause()
  await settle()
  fire('pause')
  expect(pause).toHaveBeenCalledTimes(1)
})

it('returns the text of a scanned QR code', async () => {
  const { host, scanner } = setup(async () => ({ barcodes: [{ rawValue: 'flow1.a.b' }] }) as never)
  expect(await host.scan!()).toBe('flow1.a.b')
  expect(scanner.scan).toHaveBeenCalledWith({ formats: ['QR_CODE'] })
})

it('returns null, without a log line, when the scan is cancelled', async () => {
  const { host, local } = setup(reject('scan canceled.'))
  expect(await host.scan!()).toBeNull()
  expect(await local.read(LOG)).toBeNull()
})

it('returns null and logs when the camera cannot be used', async () => {
  const { host, local, scanner } = setup(reject('User denied access to camera.'))
  expect(await host.scan!()).toBeNull()
  expect(await local.read(LOG)).toMatch(/ {2}scan {2}User denied access to camera\.\n$/)
  expect(scanner.installGoogleBarcodeScannerModule).not.toHaveBeenCalled()
})

it("asks Android for its scanner when it is not there yet, for the next try", async () => {
  const { host, scanner } = setup(reject(NO_MODULE))
  expect(await host.scan!()).toBeNull()
  expect(scanner.installGoogleBarcodeScannerModule).toHaveBeenCalledTimes(1)
})

afterEach(() => vi.unstubAllGlobals())

it('showTheme: light icons on the dark theme, dark ones on the light theme, the phone\'s own for System', () => {
  const { host, bars } = setup()
  for (const theme of ['dark', 'light', 'system'] as const) host.showTheme(theme)
  // Named for the background: DARK = light icons on a dark one.
  expect(bars.setStyle.mock.calls.map(([o]) => o.style)).toEqual(['DARK', 'LIGHT', 'DEFAULT'])
})

it('showTheme: System is set again when the phone changes its theme; a chosen theme is not', () => {
  let changed = () => {}
  vi.stubGlobal('matchMedia', () => ({ addEventListener: (_: string, cb: () => void) => { changed = cb } }))
  const { host, bars } = setup()
  host.showTheme('dark')
  changed()
  expect(bars.setStyle).toHaveBeenCalledTimes(1)
  host.showTheme('system')
  changed()
  expect(bars.setStyle.mock.calls.map(([o]) => o.style)).toEqual(['DARK', 'DEFAULT', 'DEFAULT'])
})

it('showTheme: a failure logs one line', async () => {
  const { host, bars, local } = setup()
  bars.setStyle.mockRejectedValueOnce(new Error('no window'))
  host.showTheme('dark')
  await settle()
  expect(local.files[LOG]).toMatch(/^\S+  theme  the status bar could not be set: no window\n$/)
})
