import { createHash, randomUUID } from 'node:crypto'

import { heading, offsets, recoveryIndex } from './recovery.ts'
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
  fallbackLine?: number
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
      (n.fallbackLine !== undefined && (!Number.isSafeInteger(n.fallbackLine) || n.fallbackLine < 1)) ||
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
const signature = (s: string) => hash(s).slice(0, 12)
function context(d: Source, line: number, size = 4) {
  return offsets
    .slice(0, size)
    .map((i) => {
      const s = text(d, line + i)
      return s ? signature(s) : '-'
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
  const size = markdownFile(n) ? offsets.length : 4
  n.context = context(d, line, size)
  if (range.startLine !== undefined) {
    n.startLine = startLine
    n.startAnchor = text(d, startLine)!
    n.startContext = context(d, startLine, size)
  } else {
    delete n.startLine
    delete n.startAnchor
    delete n.startContext
  }
  columns.set(n, { start: firstColumn(d, startLine), end: firstColumn(d, line) })
  delete n.detached
  delete n.fallbackLine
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

// When an edit deletes the marked line, keep an approximate row at the
// deletion site. In a whole-file rewrite keep the previous line number.
// Never use this estimate as evidence that the original text has returned.
function estimate(n: Note, edits: readonly Change[] | undefined, count: number) {
  let row = (n.fallbackLine ?? n.line) - 1
  if (!edits || count === 1) return row + 1
  for (const {
    range: { start, end },
    text,
  } of edits) {
    if (row < start.line) continue
    const added = text.split(/\r\n|\r|\n/).length - 1
    if (start.line === 0 && added === count - 1 && edits.length === 1) continue
    if (row > end.line || (row === end.line && end.character === 0))
      row += added - (end.line - start.line)
    else if (end.line > start.line) row = Math.min(row, start.line + added)
  }
  return row + 1
}

function locate(d: Source, edge: Edge, matches: number[]) {
  if (matches.length === 1 && edge.anchor) return matches[0]
  if (!edge.context) return
  const old = edge.context.split('.')
  let best = 0,
    row = 0
  for (const i of matches) {
    const near = context(d, i, old.length).split('.')
    const score = old.reduce((s, v, j) => s + (v !== '-' && v === near[j] ? (j < 2 ? 3 : 1) : 0), 0)
    if (score > best) {
      best = score
      row = i
    } else if (score === best) row = 0
  }
  return row || undefined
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
  const markdown = new Set<Edge>()
  const unresolved = new Map<Note, number>()
  const inferred = new Set<Edge>()
  function resolve(e: Edge, note: Note) {
    const detached = note.detached
    const result = detached ? undefined : edits ? project(e, edits) : e
    // VS Code can report a whole-section rewrite starting after a shared
    // prefix (e.g. "#### "). The prefix alone cannot pin a moved heading.
    const rewritten =
      edits &&
      result &&
      e.anchor &&
      edits.some(
        ({ range: { start, end } }) =>
          start.line === e.line - 1 &&
          (end.line > start.line ||
            (start.character <= e.column && end.character >= e.column + e.anchor!.length)),
      ) &&
      text(d, result.line) !== e.anchor
    if (
      result &&
      !rewritten &&
      result.line >= 1 &&
      result.line <= d.lineCount &&
      (edits ||
        e.anchor === undefined ||
        (text(d, result.line) === e.anchor &&
          (!e.context || e.context === context(d, result.line, e.context.split('.').length))))
    ) {
      found.set(e, result)
    } else if (e.anchor !== undefined) {
      pending.push(e)
      candidates.set(e.anchor, [])
      if (markdownFile(note)) markdown.add(e)
    }
    return e
  }
  const pairs = notes.map((n) => {
    if (
      n.detached &&
      edits &&
      !edits.some(
        (c) =>
          c.text.includes(n.anchor) ||
          (n.startAnchor && c.text.includes(n.startAnchor)) ||
          (markdownFile(n) &&
            (c.range.start.line !== c.range.end.line || c.text.length > 1 || c.text.includes('\n'))),
      )
    ) {
      unresolved.set(n, estimate(n, edits, d.lineCount))
      return
    }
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
    let recover: ReturnType<typeof recoveryIndex> | undefined
    for (const edge of pending) {
      const matches = candidates.get(edge.anchor!)!
      let line = locate(d, edge, matches)
      if (!line || (markdown.has(edge) && heading(edge.anchor!))) {
        recover ??= recoveryIndex(
          Array.from({ length: d.lineCount }, (_, i) => d.lineAt(i).text),
          signature,
          markdown.has(edge),
        )
        const inferredLine = recover(edge.anchor!, edge.context)
        if (!line && inferredLine) inferred.add(edge)
        line = inferredLine ?? line
      }
      if (line) found.set(edge, { line, column: firstColumn(d, line) })
    }
  }
  let changed = false
  const used = new Set<number>()
  // Keep a surviving note in preference to an ambiguous relocation.
  const priority = (pair: (typeof pairs)[number]) =>
    !pair ? 9 : (pair.n.detached ? 3 : 0) + (inferred.has(pair.end) ? 2 : pair.recovered ? 1 : 0)
  for (const pair of pairs.sort((a, b) => priority(a) - priority(b))) {
    if (!pair) continue
    const n = pair.n,
      start = found.get(pair.start),
      end = found.get(pair.end)
    if (!start || !end || start.line > end.line || used.has(end.line)) {
      // When only the first endpoint disappears we can still show the surviving end.
      unresolved.set(n, !start && end ? end.line : estimate(n, edits, d.lineCount))
      continue
    }
    used.add(end.line)
    const first = start.line === end.line ? undefined : start.line
    // Upgrade old Markdown fingerprints only after establishing the position.
    const size = markdownFile(n) ? offsets.length : 4
    if (
      n.detached ||
      n.line !== end.line ||
      n.startLine !== first ||
      n.anchor !== text(d, end.line) ||
      n.context !== context(d, end.line, size) ||
      (first && (n.startAnchor !== text(d, first) || n.startContext !== context(d, first, size)))
    ) {
      bind(n, d, end.line, start.line)
      changed = true
    }
    const col = (e: { line: number; column: number }) =>
      edits ? Math.min(d.lineAt(e.line - 1).text.length, e.column) : firstColumn(d, e.line)
    columns.set(n, { start: col(start), end: col(end) })
  }
  for (const [n, row] of unresolved) {
    const hint = row === n.line ? undefined : row
    if (!n.detached || hint !== n.fallbackLine) changed = true
    n.detached = true
    if (hint === undefined) delete n.fallbackLine
    else n.fallbackLine = hint
  }
  return changed
}
