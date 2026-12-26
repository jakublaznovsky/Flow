/**
 * `root` + a Flow-relative path. Refuses (throws) any path that could leave the folder or mean
 * something else on Windows: a backslash, a `:`, a control character, an absolute path, or an
 * empty, `.` or `..` segment. Flow's own paths never have these; a synced path is checked before.
 */
export function join(root: string, rel: string): string {
  if (/[\\:\x00-\x1f\x7f]/.test(rel) || rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`refused an unsafe path: ${JSON.stringify(rel)}`)
  }
  return `${root.replace(/[\\/]+$/, '')}/${rel}`
}
