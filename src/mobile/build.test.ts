// @vitest-environment node
import { resolveConfig } from 'vite'
import { expect, it } from 'vitest'

it('builds mobile.html into dist-mobile', async () => {
  const config = await resolveConfig({ configFile: 'vite.mobile.config.ts', logLevel: 'silent' }, 'build')
  expect(config.build.outDir).toBe('dist-mobile')
  expect(config.build.rolldownOptions.input).toBe('mobile.html')
})

it('serves on its own port, so desktop and mobile dev run together', async () => {
  const config = await resolveConfig({ configFile: 'vite.mobile.config.ts', logLevel: 'silent' }, 'serve')
  expect(config.server.port).toBe(1421)
})
