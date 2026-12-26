import { BarcodeFormat, BarcodeScanner, type BarcodeScannerPlugin } from '@capacitor-mlkit/barcode-scanning'
import { App, type AppPlugin } from '@capacitor/app'
import type { FileStore } from '../storage/fileStore'
import { logIssue } from '../storage/flowRepo'
import { syncUrl } from '../syncUrl'
import type { Settings } from '../ui/settings'
import { CapacitorDocStorage } from './capacitorDocStorage'
import type { MobileHost } from './host'

export type AppApi = Pick<AppPlugin, 'addListener' | 'minimizeApp'>
export type ScanApi = Pick<BarcodeScannerPlugin, 'scan' | 'installGoogleBarcodeScannerModule'>

/** On a phone: Capacitor's files, app events and QR scanner. */
export function deviceHost(settings: Settings, { local, app = App, scanner = BarcodeScanner }: { local: FileStore; app?: AppApi; scanner?: ScanApi }): MobileHost {
  // One native listener for the app's life: with it, Android leaves the back button to us.
  const back: (() => boolean)[] = []
  void app.addListener('backButton', () => {
    if (![...back].reverse().some((cb) => cb())) void app.minimizeApp()
  })

  const on = (event: 'pause' | 'resume', cb: () => void) => {
    // The two overloads take the same callback; a union of their names fits neither.
    const added = app.addListener(event as 'pause', cb)
    return () => { void added.then((listener) => listener.remove()) }
  }

  return {
    settings,
    deps: {
      storageFor: (spaceId) => new CapacitorDocStorage(spaceId),
      cacheFor: (spaceId) => new CapacitorDocStorage(spaceId, undefined, 'cache'),
      local,
      baseUrl: syncUrl(import.meta.env),
    },
    load: () => import('./load').then((m) => m.loadSession()),
    scan: () => scan(scanner, local),
    onBack: (cb) => {
      back.push(cb)
      return () => {
        const i = back.lastIndexOf(cb)
        if (i >= 0) back.splice(i, 1)
      }
    },
    onPause: (cb) => on('pause', cb),
    onResume: (cb) => on('resume', cb),
    now: () => new Date(),
  }
}

async function scan(scanner: ScanApi, local: FileStore): Promise<string | null> {
  try {
    const { barcodes } = await scanner.scan({ formats: [BarcodeFormat.QrCode] })
    return barcodes[0]?.rawValue ?? null
  } catch (e) {
    // The plugin rejects with these messages, without a code.
    const reason = e instanceof Error ? e.message : String(e)
    if (reason === 'scan canceled.') return null
    await logIssue(local, 'scan', reason)
    // Android downloads its scanner with the app; when that is not done yet, have it ready for the next try.
    if (reason.includes('Module is not available')) await scanner.installGoogleBarcodeScannerModule().catch(() => {})
    return null
  }
}
