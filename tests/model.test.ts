import test from 'node:test'
import assert from 'node:assert/strict'
import { make, move, track, parse, names, serialize, stageText } from '../src/model.ts'

function doc(...rows: string[]) {
  return { lineCount: rows.length, lineAt: (n: number) => ({ text: rows[n] }) }
}
const code = doc('a', 'b', 'c', 'd')
const note = (line = 2) => make('src/a.py', code, line)
const edit = (start: number, end: number, text: string, character = 0) => ({
  range: { start: { line: start, character }, end: { line: end, character } },
  text,
})

test('flat JSON round trip and Unicode', () => {
  const n = note()
  n.description = '行内 `code`\n1. 任务 **加粗**'
  const raw = serialize([n, note(1)])
  assert.equal(parse(raw)[1].description, n.description)
  assert.deepEqual(
    Object.values(JSON.parse(raw)[0]).filter((v) => typeof v === 'object'),
    [],
  )
  assert.equal(parse(raw)[0].line, 1)
})
test('same basename keeps stable, separate choices', () => {
  const a = names('src/persistence.py'),
    b = names('other/persistence.py')
  assert.equal(a[0], 'persistence.py.json')
  assert.equal(a[0], b[0])
  assert.notEqual(a[1], b[1])
  assert.deepEqual(b, names('other/persistence.py'))
  assert.ok(names('同'.repeat(150))[1].length < 250)
})
test('reject bad notes before any rewrite', () => {
  for (const raw of [
    '{}',
    '[null]',
    'bad',
    '[{"line":-1,"file":"a","description":""}]',
    JSON.stringify([note(), { ...note(), file: 'other' }]),
  ])
    assert.throws(() => parse(raw))
  const n = note()
  assert.throws(() => parse(JSON.stringify([n, n])))
})
test('insert above, then delete above', () => {
  const n = note()
  assert.ok(track([n], doc('1', '2', 'a', 'b', 'c', 'd'), [edit(0, 0, '1\r\n2\r\n')]))
  assert.equal(n.line, 4)
  track([n], code, [edit(0, 2, '')])
  assert.equal(n.line, 2)
  assert.equal(n.anchor, 'b')
})
test('insert at start of the same line, modify within it', () => {
  const n = note()
  track([n], doc('a', 'xyz', 'b', 'c', 'd'), [edit(1, 1, 'xyz\n')])
  assert.equal(n.line, 3)
  track([n], doc('a', 'xyz', 'bxyz', 'c', 'd'), [edit(2, 2, 'xyz', 1)])
  assert.equal(n.line, 3)
  assert.equal(n.anchor, 'bxyz')
})
test('move refuses collision, outside and fractional line numbers', () => {
  const a = note(),
    b = note(4)
  for (const n of [4, 5, -1, 0, 2.1]) assert.throws(() => move([a, b], a, code, n))
  assert.equal(a.line, 2)
  assert.equal(b.line, 4)
  move([a, b], a, code, 3)
  assert.equal(a.anchor, 'c')
})
test('deleting a whole line leaves its note recoverable; undo reattaches', () => {
  const n = note()
  n.description = 'keep'
  track([n], doc('a', 'c', 'd'), [edit(1, 2, '')])
  assert.ok(n.detached)
  assert.equal(n.description, 'keep')
  track([n], code, [edit(1, 1, 'b\n')])
  assert.equal(n.line, 2)
  assert.ok(!n.detached)
})
test('multiple simultaneous insertions use original offsets', () => {
  const a = note(2),
    b = note(4)
  track([a, b], doc('x', 'a', 'b', 'y', 'z', 'c', 'd'), [edit(0, 0, 'x\n'), edit(2, 2, 'y\nz\n')])
  assert.deepEqual([a.line, b.line], [3, 7])
})
test('reopen after offline edits matches repeated lines by context', () => {
  const a = note()
  track([a], doc('b', 'e', 'a', 'b', 'c', 'd'))
  assert.equal(a.line, 4)
  assert.ok(!a.detached)
  track([a], doc('q', 'b', 'w', 'x', 'b', 'z'))
  assert.ok(a.detached)
})
test('simultaneous line loss does not overwrite the survivor', () => {
  const a = note(2),
    b = note(3)
  track([a, b], doc('a', 'c', 'd'), [edit(1, 2, '')])
  assert.ok(a.detached)
  assert.ok(!b.detached)
  assert.equal(b.line, 2)
})
test('typing a prefix then Enter moves the note with the original code', () => {
  const n = note(1)
  track([n], doc('# test' + 'a', 'b', 'c', 'd'), [edit(0, 0, '# test')])
  track([n], doc('# test', 'a', 'b', 'c', 'd'), [edit(0, 0, '\n', 6)])
  assert.equal(n.line, 2)
  assert.equal(n.anchor, 'a')
})
test('old CodeTour-shaped entries gain anchors on load', () => {
  const notes = parse('[{"file":"a.py","line":1,"description":"ok"}]')
  track(notes, code)
  assert.equal(notes[0].anchor, 'a')
})

test('a blank new editor never creates a note, including after its first autosave', () => {
  const n = note()
  const notes: (typeof n)[] = []
  for (const s of ['', ' ', '\n  \t', '\u3000']) assert.equal(stageText(notes, n, '', s), false)
  assert.equal(notes.length, 0)
  assert.ok(stageText(notes, n, '', 'draft'))
  assert.equal(notes.length, 1)
  assert.ok(stageText(notes, n, '', '    '))
  assert.equal(notes.length, 0)
  assert.equal(stageText(notes, n, '', ''), false)
})
test('emptying an existing note restores the opening text, keeping its id and anchor', () => {
  const n = note()
  const opening = '开头\n\n1. item\n'
  n.description = opening
  const notes = [n]
  const expected = { ...n }
  assert.ok(stageText(notes, n, opening, 'replacement'))
  assert.ok(stageText(notes, n, opening, ' \t\n'))
  assert.deepEqual(notes, [expected])
  assert.equal(stageText(notes, n, opening, ''), false)
})
test('multiline markdown retains indentation without duplicate rows on submit', () => {
  const n = note()
  const notes: (typeof n)[] = []
  const text = '1. 测试\n2. 保留缩进\n\n    code  '
  assert.ok(stageText(notes, n, '', text))
  assert.equal(stageText(notes, n, '', text), false)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].description, text)
})
