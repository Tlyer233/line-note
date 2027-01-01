import { isDeepStrictEqual as same } from 'node:util'
import type { Note } from './model.ts'

// A position is an atomic unit. Never pair a new line with an old anchor.
// All fields except the position, body and type are retained as metadata.
function parts(note: Note) {
  const {
    line,
    anchor,
    context,
    startLine,
    startAnchor,
    startContext,
    detached,
    fallbackLine,
    description,
    type,
    ...meta
  } = note
  return {
    position: { line, anchor, context, startLine, startAnchor, startContext, detached, fallbackLine },
    description,
    type,
    meta,
  }
}

type Mode = 'local' | 'disk'
function combine(base: Note | undefined, local: Note, disk: Note, prefer: Mode) {
  const b = base && parts(base),
    l = parts(local),
    d = parts(disk)
  function choose<T>(before: T | undefined, ours: T, theirs: T): T {
    if (same(ours, theirs) || (b && same(before, theirs))) return ours
    if (b && same(before, ours)) return theirs
    return prefer === 'local' ? ours : theirs
  }
  let position = choose(b?.position, l.position, d.position)
  // A manual reattachment beats a stale detached marker, including v0.5.1
  // drafts which only had a hash and no copy of the common ancestor.
  if (
    !!local.detached !== !!disk.detached &&
    (!base || base.detached || (!same(l.position, b?.position) && !same(d.position, b?.position)))
  ) {
    position = local.detached ? d.position : l.position
  } else if (
    local.line === disk.line &&
    local.startLine === disk.startLine &&
    local.anchor === disk.anchor &&
    local.startAnchor === disk.startAnchor &&
    !!local.detached === !!disk.detached
  ) {
    // Context hashes are derived from neighboring source lines.
    position = l.position
  }
  return {
    ...choose(b?.meta, l.meta, d.meta),
    ...position,
    description: choose(b?.description, l.description, d.description),
    type: choose(b?.type, l.type, d.type),
  }
}

function byId(rows: Note[]) {
  return new Map(rows.map((n) => [n.id, n]))
}

// Produce both resolutions in one pass. They differ only where the same
// field was edited on both sides or a deletion competes with an edit.
// Unrelated changes can be written even while the user decides a conflict.
export function mergeNotes(base: Note[] | undefined, local: Note[], disk: Note[]) {
  const before = base && byId(base),
    ours = byId(local),
    theirs = byId(disk)
  const working: Note[] = [],
    writable: Note[] = []
  const conflicts: string[] = []
  for (const id of new Set([...theirs.keys(), ...ours.keys()])) {
    const b = before?.get(id),
      l = ours.get(id),
      d = theirs.get(id)
    let left = l,
      right = d
    if (same(l, d)) right = left
    else if (before && same(b, l)) left = d
    else if (before && same(b, d)) right = l
    else if (l && d) {
      left = combine(b, l, d, 'local')
      right = combine(b, l, d, 'disk')
    } else if (!before && local.length && disk.length) {
      // Legacy draft without an ancestor. Preserve unmatched rows on both sides.
      left = right = l ?? d
    }
    if (!same(left, right)) conflicts.push(id)
    if (left) working.push(left)
    if (right) writable.push(right)
  }
  return { working, writable, conflicts }
}

// Existing view and paused-tab objects hold references to their note.
export function adopt(notes: Note[], incoming: Note[]) {
  const previous = byId(notes)
  return incoming.map((row) => {
    const original = previous.get(row.id)
    if (!original) return row
    for (const key of Object.keys(original))
      if (!Object.hasOwn(row, key)) Reflect.deleteProperty(original, key)
    return Object.assign(original, row)
  })
}
