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
import { applyTheme } from './theme'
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

const root = createRoot(document.getElementById('root')!)

async function start() {
  try {
    const host = Capacitor.isNativePlatform() ? await openDevice() : browserHost()
    applyTheme(await host.settings.get('theme')) // before the first render: no flash of the other theme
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
