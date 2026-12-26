import { BarcodeFormat, BarcodeScanner, type BarcodeScannerPlugin } from '@capacitor-mlkit/barcode-scanning'
import { App, type AppPlugin } from '@capacitor/app'
import { SystemBars, SystemBarsStyle } from '@capacitor/core'
import type { FileStore } from '../storage/fileStore'
import { logIssue } from '../storage/flowRepo'
import { syncUrl } from '../syncUrl'
import type { Settings } from '../ui/settings'
import { CapacitorDocStorage } from './capacitorDocStorage'
import type { MobileHost } from './host'
import type { Theme } from './theme'

export type AppApi = Pick<AppPlugin, 'addListener' | 'minimizeApp'>
export type ScanApi = Pick<BarcodeScannerPlugin, 'scan' | 'installGoogleBarcodeScannerModule'>
export type BarsApi = Pick<typeof SystemBars, 'setStyle'>

/** Named for the background: `Dark` = light icons on a dark one. */
const BAR_STYLE: Record<Theme, SystemBarsStyle> = { dark: SystemBarsStyle.Dark, light: SystemBarsStyle.Light, system: SystemBarsStyle.Default }

/** On a phone: Capacitor's files, app events and QR scanner. */
export function deviceHost(settings: Settings, { local, app = App, scanner = BarcodeScanner, bars = SystemBars }: { local: FileStore; app?: AppApi; scanner?: ScanApi; bars?: BarsApi }): MobileHost {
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

  let theme: Theme | null = null
  const setBars = () => {
    if (theme) bars.setStyle({ style: BAR_STYLE[theme] }).catch((e) => logIssue(local, 'theme', `the status bar could not be set: ${e instanceof Error ? e.message : String(e)}`))
  }
  // Android keeps the style `Default` stood for when it was set, so it is set again when the phone's theme changes.
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => { if (theme === 'system') setBars() })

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
    showTheme: (next) => {
      theme = next
      setBars()
    },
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
