import { test } from 'node:test'
import assert from 'node:assert/strict'
import { make, track, serialize, parse } from '../src/model.ts'

const doc = (...rows: string[]) => ({
  lineCount: rows.length,
  lineAt: (i: number) => ({ text: rows[i] }),
})
const old = doc('Intro', '#### Example A', 'text', '#### Example B', 'end')
const file = 'a/notes.md'
const newer = ['# New', '', '### References', '###### Example A', '###### Example B', '']
const replace = {
  range: { start: { line: 0, character: 0 }, end: { line: 4, character: 3 } },
  text: newer.join('\n'),
}

test('relocate unique Markdown headings after an external rewrite and depth change', () => {
  const notes = [make(file, old, 2), make(file, old, 4)]
  notes[0].description = 'first'
  notes[1].description = 'second'
  assert.ok(track(notes, doc(...newer), [replace]))
  assert.deepEqual(
    notes.map((n) => [n.line, n.anchor, n.description, n.detached]),
    [
      [4, newer[3], 'first', undefined],
      [5, newer[4], 'second', undefined],
    ],
  )
  assert.equal(track(parse(serialize(notes)), doc(...newer)), false)
})
test('an already detached heading or range recovers on reopen or a subsequent edit', () => {
  for (const changes of [undefined, [replace]]) {
    const n = make(file, old, 4, 2)
    n.detached = true
    assert.ok(track([n], doc(...newer), changes))
    assert.deepEqual([n.startLine, n.line, n.detached], [4, 5, undefined])
  }
})
test('ambiguous titles, code examples and ordinary source files are not guessed', () => {
  for (const rows of [
    ['## Example A', '### Example A'],
    ['~~~md', '## Example A', '~~~'],
    ['    ## Example A'],
    ['Example A'],
    ['### Example A revised'],
  ]) {
    const n = make(file, old, 2)
    track([n], doc(...rows))
    assert.equal(n.detached, true)
  }
  const n = make('a/test.py', old, 2)
  track([n], doc(...newer))
  assert.equal(n.detached, true)
})
test('the unique real title is retained when a code fence contains a similar heading', () => {
  const n = make(file, old, 2)
  track([n], doc('~~~md', '## Example A', '~~~', '## Example A ###'))
  assert.equal(n.line, 4)
  assert.ok(!n.detached)
})
