/** The `theme` setting on `<html>`: 'light' or 'dark'. Anything else leaves it to the phone (src/ui/theme.css). */
export function applyTheme(theme: unknown): void {
  const root = document.documentElement
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme
  else delete root.dataset.theme
}
