import { createHash, randomUUID } from 'node:crypto'

import { span, type Span } from './lines.ts'
import type { NoteType } from './presentation.ts'

export type Note = Span & {
  id: string
  file: string
  startAnchor?: string
  startContext?: string
  type?: NoteType
  description: string
  anchor: string
  context?: string
  detached?: boolean
}
export type Source = { readonly lineCount: number; lineAt(n: number): { text: string } }
type Change = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } }
  text: string
}
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function names(file: string) {
  const name = file.split('/').at(-1)!
  let base = name
  if (Buffer.byteLength(base) > 218) base = Array.from(base).slice(0, 52).join('')
  return [base + '.json', base + '.' + hash(file).slice(0, 10) + '.json']
}
export function parse(raw: string): Note[] {
  const data: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
  if (!Array.isArray(data)) throw Error('笔记文件需要一个 JSON 数组')
  const ids = new Set<string>()
  return data.map((n) => {
    if (
      !n ||
      typeof n.file !== 'string' ||
      n.file !== data[0].file ||
      !Number.isSafeInteger(n.line) ||
      n.line < 1 ||
      (n.startLine !== undefined &&
        (!Number.isSafeInteger(n.startLine) || n.startLine < 1 || n.startLine > n.line)) ||
      (n.startAnchor !== undefined && typeof n.startAnchor !== 'string') ||
      (n.startContext !== undefined && typeof n.startContext !== 'string') ||
      typeof n.description !== 'string' ||
      (n.anchor !== undefined && typeof n.anchor !== 'string') ||
      (n.context !== undefined && typeof n.context !== 'string') ||
      (n.id !== undefined && typeof n.id !== 'string') ||
      (n.detached !== undefined && typeof n.detached !== 'boolean')
    )
      throw Error('笔记内容或源文件路径无效')
    const id = n.id || randomUUID()
    if (ids.has(id)) throw Error('笔记编号重复')
    ids.add(id)
    return { ...n, id }
  })
}
// Whitespace is an unfinished edit, never a saved note. If an autosaved new
// draft is erased, withdraw it; for an existing note restore its opening text.
export function stageText(notes: Note[], note: Note, original: string, input: string) {
  const text = input.trim() ? input : original
  const pos = notes.indexOf(note)
  if (!text.trim()) {
    note.description = ''
    if (pos < 0) return false
    notes.splice(pos, 1)
    return true
  }
  if (pos >= 0 && text === note.description) return false
  note.description = text
  if (pos < 0) notes.push(note)
  return true
}
export function serialize(notes: Note[]) {
  return (
    JSON.stringify(
      [...notes].sort((a, b) => a.line - b.line),
      null,
      2,
    ) + '\n'
  )
}

function text(d: Source, line: number) {
  return line < 1 || line > d.lineCount ? undefined : d.lineAt(line - 1).text.trim()
}
function context(d: Source, line: number) {
  return [-1, 1, -2, 2]
    .map((i) => {
      const s = text(d, line + i)
      return s ? hash(s).slice(0, 12) : '-'
    })
    .join('.')
}
// Keep the original character position while the user types a prefix and then
// presses Enter. That split can arrive as several separate document changes.
type Edge = { line: number; anchor?: string; context?: string; column: number }
const columns = new WeakMap<Note, { start: number; end: number }>()
const firstColumn = (d: Source, row: number) => Math.max(0, d.lineAt(row - 1).text.search(/\S/))

export function bind(n: Note, d: Source, line: number, startLine = line) {
  const range = span(startLine, line)
  if (line > d.lineCount) throw Error('行号超出当前文件范围')
  n.line = line
  n.anchor = text(d, line)!
  n.context = context(d, line)
  if (range.startLine !== undefined) {
    n.startLine = startLine
    n.startAnchor = text(d, startLine)!
    n.startContext = context(d, startLine)
  } else {
    delete n.startLine
    delete n.startAnchor
    delete n.startContext
  }
  columns.set(n, { start: firstColumn(d, startLine), end: firstColumn(d, line) })
  delete n.detached
  return n
}
export function make(file: string, d: Source, line: number, startLine = line): Note {
  return bind({ id: randomUUID(), file, line, anchor: '', description: '' }, d, line, startLine)
}
export function move(notes: Note[], n: Note, d: Source, line: number, startLine = line) {
  if (notes.some((other) => other !== n && !other.detached && other.line === line))
    throw Error('结束行已有笔记')
  return bind(n, d, line, startLine)
}

// Work backwards: all ranges in one edit event refer to the old document.
function project(edge: Edge, changes: readonly Change[]) {
  let row = edge.line - 1,
    col = edge.column
  for (const {
    range: { start: a, end: b },
    text,
  } of changes) {
    if (row < a.line) continue
    const inserted = text.split(/\r\n|\r|\n/),
      added = inserted.length - 1
    const removed = b.line - a.line
    if (row > b.line) row += added - removed
    else if (row === b.line && b.character <= col) {
      row += added - removed
      col = col - b.character + (added === 0 ? a.character : 0) + inserted[added].length
    } else if (row === a.line && !removed && !added) {
      if (a.character <= col) col = a.character
    } else if (row === a.line && a.character > col) continue
    else return // A replacement or deletion must be checked against the text.
  }
  return { line: row + 1, column: col }
}

function locate(d: Source, edge: Edge, matches: number[]) {
  if (matches.length === 1 && edge.anchor) return matches[0]
  if (!edge.context) return
  const old = edge.context.split('.')
  let best = 0,
    row = 0
  for (const i of matches) {
    const near = context(d, i).split('.')
    const score = old.reduce((s, v, j) => s + (v !== '-' && v === near[j] ? (j < 2 ? 3 : 1) : 0), 0)
    if (score > best) {
      best = score
      row = i
    } else if (score === best) row = 0
  }
  return row || undefined
}

// An agent may move a Markdown section and change its heading depth in one
// rewrite. Only use an unambiguous title, and ignore headings in fenced code.
function heading(s?: string) {
  return s
    ?.match(/^#{1,6}[ \t]+(.+)$/)?.[1]
    .replace(/[ \t]+#+$/, '')
    .trim()
}
function headingRows(d: Source, wanted: Set<string>) {
  const rows = new Map<string, number>()
  let fence = ''
  for (let i = 1; i <= d.lineCount; i++) {
    const line = d.lineAt(i - 1).text
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (delimiter?.[1].startsWith(fence) && !delimiter[2].trim()) fence = ''
    } else if (delimiter) fence = delimiter[1]
    else if (!/^(?: {4}|\t)/.test(line)) {
      const title = heading(line.trim())
      if (title && wanted.has(title)) rows.set(title, rows.has(title) ? 0 : i)
    }
  }
  return rows
}
const markdownFile = (n: Note) => /\.(?:md|mdx|markdown)$/i.test(n.file)

// Start points may coincide freely. Only the ending row owns a bubble.
// If either endpoint is lost, keep the original pair for undo / relocation.
export function track(notes: Note[], d: Source, changes?: readonly Change[]) {
  const edits = changes
    ?.slice()
    .sort(
      (a, b) =>
        b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character,
    )
  const pending: Edge[] = []
  const found = new Map<Edge, { line: number; column: number }>()
  const candidates = new Map<string, number[]>()
  const titles = new Map<Edge, string>()
  function resolve(e: Edge, note: Note) {
    const detached = note.detached
    const result = detached ? undefined : edits ? project(e, edits) : e
    if (
      result &&
      result.line >= 1 &&
      result.line <= d.lineCount &&
      (edits ||
        e.anchor === undefined ||
        (text(d, result.line) === e.anchor && (!e.context || e.context === context(d, result.line))))
    ) {
      found.set(e, result)
    } else if (e.anchor !== undefined) {
      pending.push(e)
      candidates.set(e.anchor, [])
      const title = markdownFile(note) && heading(e.anchor)
      if (title) titles.set(e, title)
    }
    return e
  }
  const pairs = notes.map((n) => {
    if (
      n.detached &&
      edits &&
      !edits.some((c) =>
        [n.anchor, n.startAnchor].some(
          (anchor) =>
            anchor !== undefined &&
            (c.text.includes(anchor) ||
              (markdownFile(n) && !!heading(anchor) && c.text.includes(heading(anchor)!))),
        ),
      )
    )
      return
    const col = columns.get(n)
    const end = resolve({ line: n.line, column: col?.end ?? 0, anchor: n.anchor, context: n.context }, n)
    const start =
      n.startLine === undefined
        ? end
        : resolve(
            {
              line: n.startLine,
              column: col?.start ?? 0,
              anchor: n.startAnchor,
              context: n.startContext,
            },
            n,
          )
    return { n, start, end, recovered: !found.has(end) }
  })
  if (pending.length) {
    for (let i = 1; i <= d.lineCount; i++) candidates.get(text(d, i)!)?.push(i)
    const byTitle = titles.size ? headingRows(d, new Set(titles.values())) : undefined
    for (const edge of pending) {
      const matches = candidates.get(edge.anchor!)!
      const line = locate(d, edge, matches) ?? (!matches.length && byTitle?.get(titles.get(edge)!))
      if (line) found.set(edge, { line, column: firstColumn(d, line) })
    }
  }
  let changed = false
  const used = new Set<number>()
  // Keep a surviving note in preference to an ambiguous relocation.
  for (const recovered of [false, true])
    for (const pair of pairs) {
      if (!pair || pair.recovered !== recovered) continue
      const n = pair.n,
        start = found.get(pair.start),
        end = found.get(pair.end)
      if (!start || !end || start.line > end.line || used.has(end.line)) {
        if (!n.detached) {
          n.detached = true
          changed = true
        }
        continue
      }
      used.add(end.line)
      const first = start.line === end.line ? undefined : start.line
      if (
        n.detached ||
        n.line !== end.line ||
        n.startLine !== first ||
        n.anchor !== text(d, end.line) ||
        n.context !== context(d, end.line) ||
        (first && (n.startAnchor !== text(d, first) || n.startContext !== context(d, first)))
      ) {
        bind(n, d, end.line, start.line)
        changed = true
      }
      const col = (e: { line: number; column: number }) =>
        edits ? Math.min(d.lineAt(e.line - 1).text.length, e.column) : firstColumn(d, e.line)
      columns.set(n, { start: col(start), end: col(end) })
    }
  return changed
}
