import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import { logIssue } from '../storage/flowRepo'
import '../ui/theme.css'
import { browserHost } from './browserHost'
import { CapacitorFileStore } from './capacitorFileStore'
import { deviceHost } from './deviceHost'
import type { MobileHost } from './host'
import { MobileSettings } from './mobileSettings'
import { applyTheme, currentTheme } from './theme'
import { MobileApp } from './ui/MobileApp'
import { OpenFailed } from './ui/OpenFailed'

async function openDevice(): Promise<MobileHost> {
  const local = new CapacitorFileStore('local')
  try {
    return deviceHost(await MobileSettings.open(), { local })
  } catch (e) {
    await logIssue(local, 'settings', `could not be opened: ${e instanceof Error ? e.message : String(e)}`)
    throw e
  }
}

/** Dev only: `?seed=1` opens the app on example data, without a server. */
async function openBrowser(): Promise<MobileHost> {
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('seed') === '1') return (await import('./seedHost')).seedHost()
  return browserHost()
}

const root = createRoot(document.getElementById('root')!)

async function start() {
  try {
    const host = Capacitor.isNativePlatform() ? await openDevice() : await openBrowser()
    applyTheme(await host.settings.get('theme')) // before the first render: no flash of the other theme
    host.showTheme(currentTheme())
    root.render(
      <StrictMode>
        <MobileApp host={host} />
      </StrictMode>,
    )
  } catch {
    root.render(<OpenFailed onRetry={() => void start()} />)
  }
}

void start()
