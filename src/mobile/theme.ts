export type Theme = 'system' | 'light' | 'dark'

/** The `theme` setting on `<html>`: 'light' or 'dark'. Anything else leaves it to the phone (src/ui/theme.css). */
export function applyTheme(theme: unknown): void {
  const root = document.documentElement
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme
  else delete root.dataset.theme
}

/** The theme now on `<html>`; `system` when the phone decides. */
export function currentTheme(): Theme {
  const { theme } = document.documentElement.dataset
  return theme === 'light' || theme === 'dark' ? theme : 'system'
}
