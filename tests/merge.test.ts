import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeNotes, adopt } from '../src/merge.ts'
import { type Note, parse, serialize } from '../src/model.ts'

const note = (id = 'a', line = 1): Note => ({
  id,
  file: 'notes.md',
  line,
  anchor: 'row ' + line,
  description: 'original',
})
const clean = (a: Note[]) => parse(serialize(a))

test('legacy draft with a stale hash recovers moved notes and later additions', () => {
  const disk = [2, 72].map((line, i) => ({ ...note(String(i), line), detached: true }))
  const draft = [note('new', 447), note('0', 462), note('1', 463)]
  const result = mergeNotes(undefined, draft, disk)
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(clean(result.writable), draft)
})
test('independent edits to the body, type and location combine without losing metadata', () => {
  const n = note()
  const local = { ...n, line: 5, anchor: 'new', startLine: 3, startAnchor: 'first', context: 'abc' }
  const disk = { ...n, description: 'updated', type: 'bug' as const }
  const result = mergeNotes([n], [local], [disk])
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(clean(result.writable), [{ ...disk, ...local, description: 'updated' }])
  const active = { ...local }
  const rows = adopt([active], result.working)
  assert.equal(active, rows[0])
  assert.equal(active.description, 'updated')
})
test('conflicting bodies preserve both versions while writing unrelated changes', () => {
  const n = note()
  const local = { ...n, description: 'mine' }
  const disk = { ...n, description: 'theirs' }
  const a = note('a2', 3),
    b = note('b2', 5)
  const x = mergeNotes([n], [local, a], [disk, b])
  assert.deepEqual(x.conflicts, ['a'])
  assert.deepEqual(clean(x.working), [local, a, b])
  assert.deepEqual(clean(x.writable), [disk, a, b])
})
test('a deletion is safe only against an unchanged version', () => {
  const n = note(),
    edit = { ...n, description: 'edit' }
  for (const x of [mergeNotes([n], [], [n]), mergeNotes([n], [n], [])]) {
    assert.deepEqual(x.conflicts, [])
    assert.deepEqual(x.writable, [])
  }
  for (const x of [mergeNotes([n], [], [edit]), mergeNotes([n], [edit], [])]) {
    assert.deepEqual(x.conflicts, ['a'])
  }
})
test('two incompatible moves keep their own start/end and shared body edits', () => {
  const n = note()
  const a = { ...note('a', 9), startLine: 5, startAnchor: 'new', description: 'text' }
  const b = note('a', 26)
  const result = mergeNotes([n], [a], [b])
  assert.deepEqual(result.conflicts, ['a'])
  assert.deepEqual(clean(result.working), [a])
  assert.deepEqual(clean(result.writable), [{ ...b, description: 'text' }])
})
