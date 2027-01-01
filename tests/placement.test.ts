import test from 'node:test'
import assert from 'node:assert/strict'
import { make, move, parse, serialize, track, type Note } from '../src/model.ts'
import { placements, visibleSpan } from '../src/placement.ts'
import { mergeNotes } from '../src/merge.ts'

const doc = (...rows: string[]) => ({
  lineCount: rows.length,
  lineAt: (i: number) => ({ text: rows[i] }),
})
const file = 'essay.md'
const original = doc('intro', 'marked', 'survivor', 'last')
const pos = (line: number, character = 0) => ({ line: line - 1, character })
const remove = (first: number, after: number) => ({
  range: { start: pos(first), end: pos(after) },
  text: '',
})
const archived = (line: number): Note => ({
  ...make(file, original, line),
  detached: true,
  description: 'retained',
})
const rowFor = (rows: Map<number, Note[]>, n: Note) =>
  [...rows].find(([, items]) => items.includes(n))?.[0]

test('opening code fence with a new parenthesized suffix is found, even with no old context', () => {
  const start = '```统计实验结果的指标分解(seed1)'
  const end = '```统计实验结果的指标分解(3-seed mean: 1/2/3)'
  const n = make(file, doc('first', start, 'old data', '```'), 2)
  n.detached = true
  n.description = 'long analysis'
  const latest = doc('added', 'heading', 'content', end, 'new data', '```')
  assert.ok(track([n], latest))
  assert.deepEqual([n.line, n.anchor, n.detached, n.description], [4, end, undefined, 'long analysis'])
  assert.ok(!track([n], latest))
})
test('code and fence markers do not compete with ordinary paragraph text', () => {
  const n = make(file, doc('```统计实验结果的指标分解(seed1)'), 1)
  track([n], doc('统计实验结果的指标分解(seed2)', '~~~', '## unrelated', '~~~'))
  assert.ok(n.detached)
  assert.equal(placements([n], 4).get(1)?.[0], n)
})
test('a changed line of code can be located after a move without Markdown rules', () => {
  const n = make('x.py', doc('def compute_percentile_of_all_candidates(scores):'), 1)
  track([n], doc('# comment', 'def compute_percentile_of_all_candidates(scores, k):'))
  assert.ok(!n.detached)
  assert.equal(n.line, 2)
})
test('deletion keeps the original row as a visible estimate and undo restores the exact anchor', () => {
  const n = make(file, original, 2)
  n.description = 'note body'
  const anchor = n.anchor,
    context = n.context
  track([n], doc('intro', 'survivor', 'last'), [remove(2, 3)])
  assert.ok(n.detached)
  assert.equal(placements([n], 3).get(2)?.[0], n)
  assert.deepEqual([n.anchor, n.context], [anchor, context])
  const [loaded] = parse(serialize([n]))
  track([loaded], original)
  assert.deepEqual([loaded.line, loaded.description, loaded.detached], [2, 'note body', undefined])
})
test('deleted blocks and further edits move a temporary marker without changing its stored anchor', () => {
  const n = make('x.py', doc('top', 'removed1', 'removed2', 'removed3', 'tail'), 4)
  track([n], doc('top', 'tail'), [remove(2, 5)])
  assert.ok(n.detached)
  assert.equal(n.fallbackLine, 2)
  track([n], doc('preface', 'top', 'tail'), [
    { range: { start: pos(1), end: pos(1) }, text: 'preface\n' },
  ])
  const [saved] = parse(serialize([n]))
  assert.equal(saved.fallbackLine, 3)
  assert.equal(saved.anchor, 'removed3')
  assert.equal(placements([saved], 3).get(3)?.[0], saved)
  move([saved], saved, doc('preface', 'top', 'tail'), 3)
  assert.equal(saved.anchor, 'tail')
  assert.ok(!saved.detached && !saved.fallbackLine)
})
test('whole rewrite retains previous line, clamps in short files and never consumes a surviving line', () => {
  const n = make(file, original, 4)
  const r = doc('a', 'b')
  track([n], r, [{ range: { start: pos(1), end: pos(4, 4) }, text: 'a\nb' }])
  assert.equal(rowFor(placements([n], 2), n), 2)
  assert.equal(rowFor(placements([n], 5), n), 4)
  const survivor = make(file, r, 2)
  assert.equal(rowFor(placements([n, survivor], 2), n), 1)
  assert.equal(rowFor(placements([n, survivor], 2), survivor), 2)
  assert.throws(() => move([n, survivor], n, r, 2))
})
test('temporary rows are deterministic, reserve free requested locations and group only when full', () => {
  const fixed = make(file, original, 2),
    a = archived(2),
    b = archived(3),
    c = archived(4)
  const notes = [a, b, c, fixed]
  const rows = placements(notes, 4)
  assert.deepEqual(
    notes.map((n) => rowFor(rows, n)),
    [1, 3, 4, 2],
  )
  const reversed = placements([...notes].reverse(), 4)
  assert.deepEqual(
    notes.map((n) => rowFor(reversed, n)),
    [1, 3, 4, 2],
  )
  for (const count of [1, 2, 3, 4]) {
    const tiny = placements(notes, count)
    assert.equal(tiny.size, count)
    assert.equal(new Set([...tiny.values()].flat()).size, 4)
    assert.ok([...tiny.keys()].every((line) => line > 0 && line <= count))
  }
})
test('temporary range is clipped only on screen, both endpoints remain recoverable', () => {
  const n = make(file, original, 4, 2)
  const notes = [n]
  track(notes, doc(''))
  assert.ok(n.detached)
  assert.deepEqual(visibleSpan(n, 1), { line: 1 })
  assert.deepEqual(visibleSpan(n, 3), { line: 3, startLine: 1 })
  assert.deepEqual([n.startLine, n.line, n.startAnchor, n.anchor], [2, 4, 'marked', 'last'])
  track(notes, original)
  assert.equal(n.detached, undefined)
})
test('confirming a temporary row clears its estimate even with a concurrent body edit', () => {
  const n = archived(3)
  n.fallbackLine = 2
  const base = { ...n }
  move([n], n, original, 2)
  const m = mergeNotes([base], [n], [{ ...base, description: 'update' }])
  assert.deepEqual(m.conflicts, [])
  const [saved] = parse(serialize(m.working))
  assert.deepEqual(
    [saved.line, saved.detached, saved.fallbackLine, saved.description],
    [2, undefined, undefined, 'update'],
  )
})
