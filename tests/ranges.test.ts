import test from 'node:test'
import assert from 'node:assert/strict'
import { label, parseLines, selected } from '../src/lines.ts'
import { make, move, parse, serialize, track } from '../src/model.ts'

const doc = (...rows: string[]) => ({
  lineCount: rows.length,
  lineAt: (i: number) => ({ text: rows[i] }),
})
const pos = (row: number, character = 0) => ({ line: row - 1, character })
const edit = (from: number, to: number, text: string) => ({
  range: { start: pos(from), end: pos(to) },
  text,
})
const source = doc('before', 'start', 'inside', 'end', 'after')

test('whole-line selections exclude an untouched next line', () => {
  assert.deepEqual(selected({ start: pos(48), end: pos(63) }), { startLine: 48, line: 62 })
  assert.deepEqual(selected({ start: pos(48, 3), end: pos(62, 2) }), { startLine: 48, line: 62 })
  assert.deepEqual(selected({ start: pos(48), end: pos(49) }), { line: 48 })
  assert.deepEqual(selected({ start: pos(48, 1), end: pos(48, 3) }), { line: 48 })
})
test('manual range input and single-line forms', () => {
  for (const s of ['48-62', 'L48-L62', ' 48 – 62 ', '48~62', '48—62'])
    assert.equal(label(parseLines(s)), 'L48-62')
  for (const s of ['22', 'L22', '22-22']) assert.equal(label(parseLines(s)), 'L22')
  for (const s of ['0', '7-3', '2-', '-1', 'a:1-2', '1.2', '1-2-3', ''])
    assert.throws(() => parseLines(s))
})
test('a range has one end marker; start and interior rows can have independent notes', () => {
  const outer = make('a', source, 4, 2),
    inner = make('a', source, 3),
    head = make('a', source, 2)
  const notes = [outer, inner, head]
  assert.equal(track(notes, source), false)
  assert.equal(notes.filter((n) => n.detached).length, 0)
  assert.throws(() => move(notes, inner, source, 4, 1))
  assert.equal(label(inner), 'L3')
  assert.equal(label(outer), 'L2-4')
  assert.throws(() => move(notes, outer, source, 6, 3))
  assert.throws(() => move(notes, outer, source, 2, 4))
  assert.equal(label(outer), 'L2-4')
  move(notes, outer, source, 5)
  assert.equal(label(outer), 'L5')
  assert.ok(!('startAnchor' in outer))
  assert.ok(!('startLine' in outer))
  move(notes, outer, source, 5, 1)
  assert.equal(label(outer), 'L1-5')
})
test('v0.3 JSON keeps the old shape; v0.4 stores two anchors without nesting', () => {
  const a = make('a', source, 4, 2),
    b = make('a', source, 3)
  const notes = parse(serialize([a, b]))
  assert.deepEqual(notes, [b, a])
  assert.equal(notes[1].startAnchor, 'start')
  assert.equal(notes[1].anchor, 'end')
  assert.ok(!('startLine' in notes[0]))
  assert.ok(!Object.values(notes[1]).some((v) => typeof v === 'object'))
  assert.equal(track(notes, source), false)
  for (const bad of [{ startLine: 0 }, { startLine: 5 }, { startAnchor: [] }, { startContext: 42 }]) {
    assert.throws(() => parse(JSON.stringify([{ ...a, ...bad }])))
  }
})
test('insertion above and inside a span, then removal inside, moves both ends independently', () => {
  const a = make('a', source, 4, 2),
    b = make('a', source, 3)
  const notes = [a, b]
  track(notes, doc('x', 'before', 'start', 'inside', 'more', 'end', 'after'), [
    edit(1, 1, 'x\n'),
    edit(4, 4, 'more\n'),
  ])
  assert.equal(label(a), 'L3-6')
  assert.equal(label(b), 'L4')
  track(notes, doc('x', 'before', 'start', 'more', 'end', 'after'), [edit(4, 5, '')])
  assert.equal(label(a), 'L3-5')
  assert.equal(a.anchor, 'end')
  assert.equal(a.startAnchor, 'start')
  assert.ok(!a.detached)
  assert.ok(b.detached)
})
test('lost range endpoints stay recoverable on undo without claiming the internal note', () => {
  const a = make('a', source, 4, 2),
    b = make('a', source, 3)
  a.description = 'preserve me'
  track([a, b], doc('before', 'inside', 'end', 'after'), [edit(2, 3, '')])
  assert.ok(a.detached)
  assert.equal(a.description, 'preserve me')
  assert.equal(label(b), 'L2')
  assert.ok(!b.detached)
  track([a, b], source, [edit(2, 2, 'start\n')])
  assert.equal(label(a), 'L2-4')
  assert.ok(!a.detached)
  assert.equal(label(b), 'L3')
})
test('reopen relocates both ends and detaches a reversed pair', () => {
  const original = make('a', source, 4, 2)
  const [a] = parse(serialize([original]))
  track([a], doc('prepended', 'before', 'start', 'inside', 'new', 'end', 'after'))
  assert.equal(label(a), 'L3-6')
  track([a], doc('end', 'inside', 'start'))
  assert.ok(a.detached)
  assert.equal(label(a), 'L3-6')
})
