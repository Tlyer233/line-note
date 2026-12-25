import type { MarkdownIt } from 'markdown-it'

// Only recognize a bare break in inline Markdown. Code spans, fenced code,
// escapes and TeX are already consumed by their own rules. Keep html: false.
export function lineBreaks(md: MarkdownIt) {
  const tag = /<br[ \t]*\/?>/iy
  md.inline.ruler.before('html_inline', 'note_break', (state, silent) => {
    if (state.src[state.pos] !== '<') return false
    tag.lastIndex = state.pos
    if (!tag.test(state.src) || tag.lastIndex > state.posMax) return false
    if (!silent) state.push('hardbreak', 'br', 0).markup = '<br>'
    state.pos = tag.lastIndex
    return true
  })
  // A visual break within a cell or paragraph doesn't advance the source row.
  md.renderer.rules.softbreak = md.renderer.rules.hardbreak = (tokens, i) =>
    tokens[i].markup === '<br>' ? '<br>' : '<br data-source-break>'
}
