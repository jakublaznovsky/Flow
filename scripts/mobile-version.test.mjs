import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { androidVersion, iosVersion, versionCode } from './mobile-version.mjs'

it('makes a version code that grows with the version', () => {
  expect(versionCode('0.6.0')).toBe(600)
  expect(versionCode('1.2.3')).toBe(10203)
  expect(versionCode('1.12.3')).toBe(11203)
})

it('refuses a version it cannot turn into a code', () => {
  for (const v of ['1.0', '1.0.0-beta', '1.100.0', '1.0.100']) expect(() => versionCode(v)).toThrow(/version/)
})

it('sets the version in the Android build file', () => {
  const text = androidVersion(readFileSync('mobile/android/app/build.gradle', 'utf8'), '7.8.9')
  expect(text).toMatch(/^ +versionCode 70809$/m)
  expect(text).toMatch(/^ +versionName "7\.8\.9"$/m)
})

it('sets the version in every iOS build configuration', () => {
  const text = iosVersion(readFileSync('mobile/ios/App/App.xcodeproj/project.pbxproj', 'utf8'), '7.8.9')
  expect(text.match(/MARKETING_VERSION = .*/g)).toEqual(['MARKETING_VERSION = 7.8.9;', 'MARKETING_VERSION = 7.8.9;'])
})

it('the committed native projects have the version of package.json', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  for (const [path, set] of [['mobile/android/app/build.gradle', androidVersion], ['mobile/ios/App/App.xcodeproj/project.pbxproj', iosVersion]]) {
    const text = readFileSync(path, 'utf8')
    expect(set(text, version), `${path}: run node scripts/mobile-version.mjs`).toBe(text)
  }
})

it('fails when a file has no version to set', () => {
  expect(() => androidVersion('android {}', '1.0.0')).toThrow(/versionCode/)
  expect(() => iosVersion('', '1.0.0')).toThrow(/MARKETING_VERSION/)
})
