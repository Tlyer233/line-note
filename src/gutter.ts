import * as v from 'vscode'
import type { Note } from './model'
import { colors, noteType, noteTypes, type NoteType } from './presentation'

// VS Code doesn't expose per-thread colors. Paint a non-interactive decoration
// over the original hit target. The containing block is Monaco's clipped .margin,
// so scrolling, changes in line-number width and split panes don't move the icon.
// Only this decoration's CSS is affected. No theme, workbench or file contents
// are interpolated here. If the renderer stops accepting placement declarations,
// the SVG remains an ordinary colored gutter icon.
function bubble(type: NoteType, right: number) {
  const color = colors[type]
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">' +
    '<rect width="16" height="16" rx="3" fill="' +
    color +
    '"/>' +
    '<path d="M4 3.7h8q1 0 1 1v5q0 1-1 1H8l-3.5 2.7v-2.7H4q-1 0-1-1v-5q0-1 1-1Z" fill="none" stroke="#272530" stroke-width="1.2" stroke-linejoin="round"/></svg>'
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
    const rows = new Map<NoteType, v.Range[]>()
    if (
      config.get('glyphMargin', true) &&
      v.workspace.getConfiguration('comments').get('visible', true)
    ) {
      for (const n of notes) {
        if (n.detached || n.line > doc.lineCount) continue
        const type = noteType(n.type)
        if (!rows.has(type)) rows.set(type, [])
        rows.get(type)!.push(new v.Range(n.line - 1, 0, n.line - 1, 0))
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
      for (const type of noteTypes) {
        const ranges = rows.get(type)
        if (!ranges) continue
        const key = type + '-' + right
        let style = this.styles.get(key)
        if (!style) {
          style = bubble(type, right)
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
