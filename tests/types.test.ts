import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, serialize, move, stageText, type Note } from '../src/model.ts'
import { colors, nextType, noteType } from '../src/presentation.ts'

const legacy = '[{"file":"reader.ts","line":2,"description":"原文"}]'
const source = { lineCount: 5, lineAt: (n: number) => ({ text: 'item ' + n }) }
test('legacy notes keep their format and cycle through four distinct colors', () => {
  const [n] = parse(legacy)
  assert.equal(noteType(n.type), 'note')
  assert.ok(!Object.hasOwn(JSON.parse(serialize([n]))[0], 'type'))
  const seen = new Set<string>()
  for (const type of ['todo', 'bug', 'hack', 'note']) {
    n.type = nextType(noteType(n.type))
    assert.equal(n.type, type)
    seen.add(colors[n.type])
    assert.equal(parse(serialize([n]))[0].type, type)
  }
  assert.equal(seen.size, 4)
})
test('type selection alone never creates an empty note, and survives moving a range', () => {
  const notes: Note[] = []
  const [draft] = parse(legacy)
  draft.type = 'hack'
  assert.equal(stageText(notes, draft, '', '  '), false)
  assert.equal(notes.length, 0)
  stageText(notes, draft, '', '# 新想法')
  move(notes, draft, source, 5, 3)
  const [saved] = parse(serialize(notes))
  assert.deepEqual(
    [saved.startLine, saved.line, saved.type, saved.description],
    [3, 5, 'hack', '# 新想法'],
  )
  assert.equal(stageText(notes, draft, '', ''), true)
  assert.equal(notes.length, 0)
})
test('unknown type does not supply arbitrary style values or invalidate other notes', () => {
  for (const value of [null, false, 0, '__proto__', 'invalid', 'constructor', ['bug']]) {
    assert.equal(noteType(value), 'note')
    assert.equal(nextType(noteType(value)), 'todo')
  }
})
