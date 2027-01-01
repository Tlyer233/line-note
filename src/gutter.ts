import * as v from 'vscode'
import type { Note } from './model'
import { placements } from './placement'
import { colors, noteType, type NoteType } from './presentation'

// VS Code doesn't expose per-thread colors. Paint a non-interactive decoration
// over the original hit target. The containing block is Monaco's clipped .margin,
// so scrolling, changes in line-number width and split panes don't move the icon.
// Only this decoration's CSS is affected. No theme, workbench or file contents
// are interpolated here. If the renderer stops accepting placement declarations,
// the SVG remains an ordinary colored gutter icon.
function bubble(type: NoteType, right: number, uncertain: boolean) {
  const color = colors[type]
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">' +
    '<rect width="16" height="16" rx="3" fill="' +
    color +
    '"/>' +
    '<path d="M4 3h8q1.5 0 1.5 1.5v5q0 1.5-1.5 1.5H8l-3.5 2.7V11H4q-1.5 0-1.5-1.5v-5Q2.5 3 4 3Z" fill="none" stroke="#272530" stroke-width="1.2" stroke-linejoin="round"/>' +
    (uncertain
      ? '<path d="M6.5 5.7c0-1.9 3-1.9 3-.2C9.5 6.8 8 6.5 8 8M8 9.5v.05" stroke="#272530" stroke-width="1.3" stroke-linecap="round" fill="none"/>'
      : '') +
    '</svg>'
  return v.window.createTextEditorDecorationType({
    gutterIconPath: v.Uri.parse('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')),
    gutterIconSize: [
      '16px 16px',
      'pointer-events:none',
      'position:fixed!important',
      'left:auto!important',
      'right:' + right + 'px',
      'width:19px!important',
      'z-index:21',
      'border-radius:3px',
      'background-color:' + color,
      'box-shadow:0 1px ' + color,
    ].join(';'),
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
  })
}

export class Gutter implements v.Disposable {
  private styles = new Map<string, v.TextEditorDecorationType>()
  private reserved = new WeakMap<v.TextEditor, number>()
  private drawn = new WeakMap<v.TextEditor, Set<v.TextEditorDecorationType>>()

  paint(doc: v.TextDocument, notes: Note[]) {
    const config = v.workspace.getConfiguration('editor', doc)
    const fold = config.get('folding', true) && config.get<string>('showFoldingControls') !== 'never'
    const rows = new Map<string, { type: NoteType; uncertain: boolean; ranges: v.Range[] }>()
    if (
      config.get('glyphMargin', true) &&
      v.workspace.getConfiguration('comments').get('visible', true)
    ) {
      for (const [line, group] of placements(notes, doc.lineCount)) {
        const type = noteType(group[0].type)
        const uncertain = !!group[0].detached || group.length > 1
        const key = type + (uncertain ? '?' : '')
        if (!rows.has(key)) rows.set(key, { type, uncertain, ranges: [] })
        rows.get(key)!.ranges.push(new v.Range(line - 1, 0, line - 1, 0))
      }
    }
    for (const ed of v.window.visibleTextEditors) {
      if (ed.document !== doc) continue
      // Monaco reserves the comment lane when this editor is created. Toggling
      // folding later adds/removes a separate 16px lane without re-reserving it.
      if (!this.reserved.has(ed)) this.reserved.set(ed, fold ? 23 : 34)
      const lane = this.reserved.get(ed)! + (fold ? 16 : 0)
      const right = lane - 2 - 19 // inset + native glyph including its padding
      const previous = this.drawn.get(ed)
      const current = new Set<v.TextEditorDecorationType>()
      for (const [name, { type, uncertain, ranges }] of rows) {
        const key = name + '-' + right
        let style = this.styles.get(key)
        if (!style) {
          style = bubble(type, right, uncertain)
          this.styles.set(key, style)
        }
        ed.setDecorations(style, ranges)
        current.add(style)
      }
      if (previous) for (const style of previous) if (!current.has(style)) ed.setDecorations(style, [])
      this.drawn.set(ed, current)
    }
  }
  dispose() {
    for (const style of this.styles.values()) style.dispose()
    this.styles.clear()
  }
}
