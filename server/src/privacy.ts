import policy from '../../docs/privacy-policy.md'

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Escaped text with `**bold**` and `` `code` `` (all the policy uses). */
const inline = (s: string) =>
  escape(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>')

/**
 * A tiny Markdown → HTML conversion: `#`–`###` headings, `- ` lists (indented lines continue an
 * item), paragraphs (blank-line separated). Everything else is plain, escaped text.
 */
export function markdownToHtml(md: string): string {
  const out: string[] = []
  let para: string[] = []
  let items: string[] | null = null
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`)
    para = []
  }
  const flushList = () => {
    if (items) out.push(`<ul>${items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul>`)
    items = null
  }
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading) {
      flushPara()
      flushList()
      const n = heading[1].length
      out.push(`<h${n}>${inline(heading[2])}</h${n}>`)
    } else if (/^[-*]\s+/.test(line)) {
      flushPara()
      items ??= []
      items.push(line.replace(/^[-*]\s+/, ''))
    } else if (line.trim() === '') {
      flushPara()
      flushList()
    } else if (items && /^\s+/.test(line)) {
      items[items.length - 1] += ' ' + line.trim()
    } else {
      flushList()
      para.push(line.trim())
    }
  }
  flushPara()
  flushList()
  return out.join('\n')
}

const STYLE = 'body{font:16px/1.55 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}'
  + 'h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:1.8rem}'
  + '@media (prefers-color-scheme:dark){body{color:#e8e8e8;background:#1b1b1b}}'

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flow Privacy Policy</title><style>${STYLE}</style></head>
<body>
${markdownToHtml(policy)}
</body></html>
`

export function privacyResponse(): Response {
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'cache-control': 'public, max-age=3600',
    },
  })
}
