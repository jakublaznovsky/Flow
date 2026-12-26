// Puts the version of package.json into the native projects (`npm run mobile:sync` runs it).
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ANDROID = 'mobile/android/app/build.gradle'
const IOS = 'mobile/ios/App/App.xcodeproj/project.pbxproj'

/** Android's whole-number version: 1.2.3 → 10203. */
export function versionCode(version) {
  const m = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(version)
  if (!m) throw new Error(`cannot make a version code from version ${version} (x.y.z, y and z up to 99)`)
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3])
}

function replace(text, pattern, value) {
  if (!text.match(pattern)) throw new Error(`no ${pattern} found`)
  return text.replace(pattern, value)
}

export function androidVersion(text, version) {
  const code = replace(text, /\bversionCode \d+/, `versionCode ${versionCode(version)}`)
  return replace(code, /\bversionName "[^"]*"/, `versionName "${version}"`)
}

export function iosVersion(text, version) {
  return replace(text, /\bMARKETING_VERSION = [^;]*;/g, `MARKETING_VERSION = ${version};`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../', import.meta.url)
  const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  for (const [path, set] of [[ANDROID, androidVersion], [IOS, iosVersion]]) {
    const file = new URL(path, root)
    writeFileSync(file, set(readFileSync(file, 'utf8'), version))
  }
}
