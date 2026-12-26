import { initializeWasm, isWasmInitialized } from '@automerge/automerge/slim'
import wasmUrl from '@automerge/automerge/automerge.wasm?url'

/**
 * The app's lazy door to sync (main.tsx only; tests import `start.ts` directly). In the app build
 * `@automerge/automerge` resolves to its `/slim` entry (vite.config.ts), which needs its WASM
 * initialised once: the `.wasm` file is a separate asset fetched from the app itself (no network),
 * and both stay out of the main chunk.
 */
export async function loadSync(): Promise<typeof import('./start')> {
  await initAutomerge()
  return import('./start')
}

/** Automerge's WASM, once (also for the phone's door, src/mobile/load.ts). */
export async function initAutomerge(): Promise<void> {
  if (!isWasmInitialized()) await initializeWasm(wasmUrl)
}
