import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { formulaAt, typeset, type Formula } from './math'

class FormulaWidget extends WidgetType {
  constructor(
    readonly math: Formula,
    readonly html: string,
  ) {
    super()
  }
  eq(other: FormulaWidget) {
    return this.math.from === other.math.from && this.html === other.html
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'formula'
    el.innerHTML = this.html
    el.title = '点击编辑公式'
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const position =
        this.math.from +
        (this.math.display || view.state.sliceDoc(this.math.from, this.math.from + 1) === '\\' ? 2 : 1)
      view.dispatch({ selection: { anchor: position }, scrollIntoView: true })
      view.focus()
    })
    return el
  }
}

// Multi-line replacements have to be provided directly, before CodeMirror
// computes the viewport. Inside a formula the cursor reveals the original TeX.
function build(state: EditorState) {
  const src = state.doc.toString()
  const spans: Range<Decoration>[] = []
  if (!/[\\$]/.test(src)) return Decoration.none
  const skip: { from: number; to: number }[] = []
  syntaxTree(state).iterate({
    enter(node) {
      if (['FencedCode', 'CodeBlock', 'InlineCode', 'URL', 'HTMLBlock', 'HTMLTag'].includes(node.name)) {
        skip.push({ from: node.from, to: node.to })
        return false
      }
    },
  })
  let next = 0
  const markers = /[\\$]/g
  for (let match; (match = markers.exec(src)); ) {
    const start = match.index
    while (next < skip.length && skip[next].to <= start) next++
    const code = skip[next]
    if (code && start >= code.from) {
      markers.lastIndex = code.to
      continue
    }
    const m = formulaAt(src, start, code?.from)
    if (!m) continue
    markers.lastIndex = m.to
    if (state.selection.ranges.some((r) => r.from < m.to && r.to > m.from)) continue
    const html = typeset(m.tex, m.display)
    if (html) spans.push(Decoration.replace({ widget: new FormulaWidget(m, html) }).range(m.from, m.to))
  }
  return Decoration.set(spans)
}

export const liveMath = StateField.define({
  create: build,
  update(decorations, tr) {
    return tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? build(tr.state)
      : decorations
  },
  provide: (field) => EditorView.decorations.from(field),
})
