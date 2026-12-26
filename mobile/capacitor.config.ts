import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The phone app around `dist-mobile` (built by `npm run mobile:build`). The CLI reads this file from
 * its working directory: use the root scripts (`npm run mobile:sync`), or run `npx cap …` in `mobile/`.
 */
const config: CapacitorConfig = {
  appId: 'com.flowplanner.app',
  appName: 'Flow',
  webDir: '../dist-mobile',
  // The plugins are dependencies of the root package.json, where the CLI does not look for them.
  includePlugins: [
    '@aparajita/capacitor-secure-storage',
    '@capacitor-mlkit/barcode-scanning',
    '@capacitor/app',
    '@capacitor/filesystem',
    '@capacitor/preferences',
  ],
}

export default config
