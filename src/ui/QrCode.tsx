import { useEffect, useState } from 'react'

/** The code as a QR code, drawn here (the library is loaded with the code; no network). */
export default function QrCode({ text }: { text: string }) {
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    void import('uqr').then(({ encode }) => {
      if (cancelled) return
      const { size, data } = encode(text, { border: 4 })
      let path = ''
      data.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x} ${y}h1v1h-1z` }))
      setQr({ size, path })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [text])
  if (!qr) return null
  return (
    <svg className="sync-qr" role="img" aria-label="Pairing code as a QR code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  )
}
