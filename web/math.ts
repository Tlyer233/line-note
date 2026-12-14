import type { MarkdownIt } from 'markdown-it'
import katex from 'katex'

export type Formula = { from: number; to: number; tex: string; display: boolean }

function escaped(src: string, at: number) {
  let count = 0
  while (at > 0 && src[--at] === '\\') count++
  return count % 2 !== 0
}

// Run before Markdown consumes backslashes. Keep dollar amounts, code and
// incomplete expressions as typed. The editor and preview use the same grammar.
export function formulaAt(src: string, from: number, limit = src.length): Formula | undefined {
  const prefix = src.slice(from, from + 2)
  const close =
    prefix === '\\['
      ? '\\]'
      : prefix === '\\('
        ? '\\)'
        : prefix === '$$'
          ? '$$'
          : src[from] === '$'
            ? '$'
            : ''
  if (!close || escaped(src, from)) return
  const start = from + close.length
  const display = close === '\\]' || close === '$$'
  if (close === '$' && (src[from - 1] === '$' || /\s/.test(src[start] || ' '))) return
  for (let end = start; end < limit && end - start <= 16384; end++) {
    if (!display && src[end] === '\n') return
    if (!src.startsWith(close, end) || escaped(src, end)) continue
    if (end + close.length > limit) return
    if (close === '$' && (/\s/.test(src[end - 1]) || /[\d$]/.test(src[end + 1] || ''))) return
    const tex = src.slice(start, end).trim()
    if (tex) return { from, to: end + close.length, tex, display }
    return
  }
}

export function typeset(tex: string, display: boolean) {
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      trust: false,
      strict: 'ignore',
      throwOnError: true,
      maxExpand: 500,
      maxSize: 30,
    })
  } catch {
    return undefined
  }
}

export function mathPlugin(md: MarkdownIt) {
  md.inline.ruler.before('escape', 'note_math', (state, silent) => {
    const m = formulaAt(state.src, state.pos, state.posMax)
    if (!m) return false
    if (!silent) {
      const token = state.push('note_math', 'span', 0)
      token.content = m.tex
      token.markup = state.src.slice(m.from, m.to)
      token.meta = { display: m.display }
    }
    state.pos = m.to
    return true
  })
  md.block.ruler.before(
    'fence',
    'note_math_block',
    (state, start, end, silent) => {
      if (state.sCount[start] - state.blkIndent >= 4) return false
      const offset = state.bMarks[start] + state.tShift[start]
      const m = formulaAt(state.src, offset, state.eMarks[end - 1])
      if (!m?.display) return false
      let last = start
      while (last < end && state.eMarks[last] < m.to) last++
      if (last >= end || state.src.slice(m.to, state.eMarks[last]).trim()) return false
      if (silent) return true
      const token = state.push('note_math_block', 'div', 0)
      token.content = m.tex
      token.markup = state.src.slice(m.from, m.to)
      token.meta = { display: true }
      token.map = [start, last + 1]
      state.line = last + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )
  md.renderer.rules.note_math = md.renderer.rules.note_math_block = (tokens, i) => {
    const t = tokens[i],
      html = typeset(t.content, t.meta?.display === true) ?? md.utils.escapeHtml(t.markup)
    return t.block
      ? '<div class="math-block" data-row="' + (t.map?.[0] ?? 0) + '">' + html + '</div>'
      : html
  }
}
