import { lazy, Suspense, useState } from 'react'
import { AI_MODELS, type AiModel } from '../ai/claude'
import type { ColumnId } from '../model/board'
import type { ShortcutStatus } from '../shortcut'
import { COLUMNS } from './BoardView'
import type { SyncSettingsProps } from './SyncSettings'

// Settings → Sync is its own small chunk (only builds with a sync server show it).
const SyncSettings = lazy(() => import('./SyncSettings'))

interface Props {
  hasKey: boolean
  model: AiModel
  onSaveKey: (key: string) => void
  onRemoveKey: () => void
  onModel: (model: AiModel) => void
  hiddenColumns?: readonly ColumnId[]
  onColumnVisible?: (id: ColumnId, visible: boolean) => void
  /** Quick-capture shortcut state (Tauri only); no line when omitted. */
  shortcut?: ShortcutStatus
  /** Whether the Calendar shows ISO week numbers (local setting `showWeekNumber`). */
  showWeekNumber?: boolean
  onShowWeekNumber?: (on: boolean) => void
  /** Settings → Sync (only when the host offers sync). */
  sync?: SyncSettingsProps
}

/**
 * Settings view: the owner's Claude API key and model (the key is never shown again once saved),
 * which board columns are shown, whether the Calendar shows week numbers, whether the
 * quick-capture shortcut is available, sync with other devices (when offered), and the app version.
 */
export default function SettingsPanel({
  hasKey, model, onSaveKey, onRemoveKey, onModel, hiddenColumns = [], onColumnVisible, shortcut,
  showWeekNumber = false, onShowWeekNumber, sync,
}: Props) {
  const [draft, setDraft] = useState('')
  // Only the four columns count for "one stays visible"; the Done bar can always be turned off.
  const columns = COLUMNS.filter(({ id }) => id !== 'done')
  const visibleCount = columns.length - columns.filter(({ id }) => hiddenColumns.includes(id)).length
  return (
    <section className="settings-view" aria-label="Settings">
      <div className="settings-card">
        <h2>Settings</h2>
        <h3>Claude</h3>
        <form
          className="settings-field"
          onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { onSaveKey(draft.trim()); setDraft('') } }}
        >
          <label htmlFor="settings-api-key">Claude API key</label>
          <div className="settings-row">
            <input
              id="settings-api-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={hasKey ? 'Paste a new key to replace it' : 'sk-ant-…'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="btn primary" disabled={!draft.trim()}>Save</button>
            {hasKey && <button type="button" className="btn" onClick={onRemoveKey}>Remove</button>}
          </div>
          {hasKey && <p className="settings-status">A key is saved on this computer.</p>}
        </form>
        <div className="settings-field">
          <label htmlFor="settings-model">Model</label>
          <select id="settings-model" value={model} onChange={(e) => onModel(e.target.value as AiModel)}>
            {AI_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        <p className="settings-privacy">
          Your key stays on this computer, in Flow's own settings, never in your Flow folder. Pressing an AI button
          sends the Flow data in that request (recent days, tasks, projects and notes) to Anthropic.
        </p>
        <h3 className="settings-section">Board columns</h3>
        <fieldset className="settings-columns" aria-label="Board columns">
          {COLUMNS.map(({ id, title }) => {
            const visible = !hiddenColumns.includes(id)
            const last = id !== 'done' && visible && visibleCount === 1
            return (
              <label key={id} className="settings-check" title={last ? 'At least one column stays visible' : undefined}>
                <input
                  type="checkbox"
                  checked={visible}
                  disabled={last}
                  title={last ? 'At least one column stays visible' : undefined}
                  onChange={(e) => onColumnVisible?.(id, e.target.checked)}
                />
                {title}
              </label>
            )
          })}
        </fieldset>
        <h3 className="settings-section">Calendar</h3>
        <label className="settings-check settings-week-number">
          <input type="checkbox" checked={showWeekNumber} onChange={(e) => onShowWeekNumber?.(e.target.checked)} />
          Show week number
        </label>
        {shortcut && (
          <p className="settings-status settings-shortcut">
            {shortcut.ok
              ? `Quick capture: ${shortcut.label}`
              : "Quick capture shortcut isn't available — another app may be using it."}
          </p>
        )}
        {sync && (
          <>
            <h3 className="settings-section">Sync</h3>
            <Suspense fallback={null}><SyncSettings {...sync} /></Suspense>
          </>
        )}
        <p className="settings-version">{`Flow ${__APP_VERSION__}`}</p>
      </div>
    </section>
  )
}
