import type { Note } from './model.ts'
import type { Span } from './lines.ts'

// Keep temporary locations separate from the last confirmed source anchors.
// A row owns one clickable marker, even if a rewrite left fewer rows than notes.
export function placements(notes: readonly Note[], lineCount: number) {
  const rows = new Map<number, Note[]>()
  const last = Math.max(1, lineCount)
  const preferred = (n: Note) => Math.min(last, n.detached ? (n.fallbackLine ?? n.line) : n.line)
  const add = (line: number, n: Note) => {
    const items = rows.get(line)
    if (items) items.push(n)
    else rows.set(line, [n])
  }
  const pending: Note[] = []
  for (const n of notes) {
    if (!n.detached && n.line <= last && !rows.has(n.line)) add(n.line, n)
    else pending.push(n)
  }
  // Reserve every requested free row before moving any displaced markers.
  pending.sort((a, b) => a.line - b.line || a.id.localeCompare(b.id))
  const displaced: Note[] = []
  for (const n of pending) {
    const line = preferred(n)
    if (!rows.has(line)) add(line, n)
    else displaced.push(n)
  }
  for (const n of displaced) {
    const desired = preferred(n)
    let line = desired
    if (rows.size < last) {
      for (let delta = 1; delta < last; delta++) {
        if (desired + delta <= last && !rows.has(desired + delta)) {
          line = desired + delta
          break
        }
        if (desired - delta >= 1 && !rows.has(desired - delta)) {
          line = desired - delta
          break
        }
      }
    }
    add(line, n)
  }
  return rows
}

export function visibleSpan(note: Note, line: number): Span {
  if (note.startLine === undefined) return { line }
  const start = Math.max(1, line - (note.line - note.startLine))
  return start < line ? { line, startLine: start } : { line }
}
