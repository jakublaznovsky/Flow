/** Something of this phone could not be read (logged): nothing is shown as missing, and nothing is lost. */
export function OpenFailed({ onRetry }: { onRetry(): void }) {
  return (
    <div className="m-app m-welcome">
      <h1>Flow</h1>
      <button type="button" className="m-hit m-btn" onClick={onRetry}>Try again</button>
    </div>
  )
}
