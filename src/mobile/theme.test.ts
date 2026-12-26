import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { applyTheme, currentTheme } from './theme'

it('puts a chosen theme on <html>, and nothing when the phone decides', () => {
  applyTheme('dark')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(currentTheme()).toBe('dark')
  applyTheme('light')
  expect(document.documentElement.dataset.theme).toBe('light')
  applyTheme(undefined)
  expect(document.documentElement).not.toHaveAttribute('data-theme')
  expect(currentTheme()).toBe('system')
  applyTheme('blue') // not a theme
  expect(document.documentElement).not.toHaveAttribute('data-theme')
})

it('has the same dark tokens whether the system or the setting asks for them', () => {
  const css = readFileSync('src/ui/theme.css', 'utf8') // Vitest blanks imported CSS
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    expect(at).toBeGreaterThan(-1)
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).split('\n').map((l) => l.trim())
      .filter((l) => l.startsWith('--'))
  }
  const system = block(':root:not([data-theme])')
  expect(system.length).toBeGreaterThan(20)
  expect(block(':root[data-theme="dark"]')).toEqual(system)
})
