import test from 'node:test'
import assert from 'node:assert/strict'
import { make, track, serialize, parse, move } from '../src/model.ts'

function doc(...lines: string[]) {
  return { lineCount: lines.length, lineAt: (i: number) => ({ text: lines[i] }) }
}
const file = 'writing.md'
const old = [
  'before',
  'one',
  'two',
  'three',
  'four',
  'previous',
  'old marker',
  'following',
  'five',
  'six',
  'seven',
  'eight',
  'after',
]
const rewrite = (lines: string[]) => [
  {
    range: { start: { line: 0, character: 0 }, end: { line: old.length - 1, character: 5 } },
    text: lines.join('\n'),
  },
]

test('a moved, rewritten section can recover even after the four closest context lines change', () => {
  const note = make(file, doc(...old), 7)
  note.description = 'todo body'
  note.type = 'todo'
  const replacement = [
    'new prefix',
    ...old.slice(0, 4),
    'a',
    'b',
    'replacement',
    'c',
    'd',
    ...old.slice(9),
  ]
  for (const edits of [undefined, rewrite(replacement)]) {
    const [n] = parse(serialize([note]))
    assert.ok(track([n], doc(...replacement), edits))
    assert.deepEqual(
      [n.line, n.anchor, n.type, n.description, n.detached],
      [8, 'replacement', 'todo', 'todo body', undefined],
    )
    assert.equal(track([n], doc(...replacement)), false)
  }
})

test('legacy four-hash context can recover a single replacement from unique neighbors', () => {
  const n = make(file, doc(...old), 7)
  n.context = n.context!.split('.').slice(0, 4).join('.')
  n.detached = true
  const current = doc('prefix', 'previous', 'revised marker', 'following')
  track([n], current)
  assert.deepEqual([n.line, n.anchor, n.detached], [3, 'revised marker', undefined])
})

test('removed paragraphs keep their note, including when later restored with revised text', () => {
  const original = '为了验证视觉重排模块的独立价值，这里需要补充消融实验。'
  const n = make(file, doc('before', original, 'after'), 2)
  n.description = 'recover this'
  track([n], doc('before', 'after'))
  assert.equal(n.detached, true)
  const replacement = ['## References', '为了验证视觉重排模块的独立价值，这里还需要补充消融实验。']
  track([n], doc(...replacement), rewrite(replacement))
  assert.equal(n.line, 2)
  assert.equal(n.anchor, replacement[1])
  assert.equal(n.description, 'recover this')
  assert.ok(!n.detached)
})

test('no guesses for similar alternatives, deleted content or a completely unrelated replacement', () => {
  const n = make(file, doc(...old), 7)
  for (const lines of [
    old.filter((x) => x !== 'old marker'),
    ['before', 'totally unrelated', 'after'],
    ['previous', 'following'],
    ['previous', 'a', 'following', 'previous', 'b', 'following'],
  ]) {
    const [copy] = parse(serialize([n]))
    track([copy], doc(...lines))
    assert.equal(copy.detached, true)
    assert.equal(copy.anchor, 'old marker')
  }
  const original = '拟开展的独立检索消融实验与复核记录'
  const near = make(file, doc(original), 1)
  track([near], doc(original + '甲', original + '乙'))
  assert.equal(near.detached, true)
})

test('Markdown format, status and punctuation changes may accompany a move', () => {
  const n = make(file, doc('#### 检查召回率：结果如何？'), 1)
  track([n], doc('new', '### ☑️ **检查召回率: 结果如何?**'))
  assert.equal(n.line, 2)
  assert.ok(!n.detached)
})
test('a fallback never displaces a sound marker, and manual recovery is stable', () => {
  const n = make(file, doc('previous', 'old marker', 'following'), 2)
  const current = doc('top', 'previous', 'new marker', 'following')
  const survivor = make(file, current, 3)
  track([n, survivor], current)
  assert.ok(n.detached)
  assert.ok(!survivor.detached)
  move([n, survivor], n, current, 1)
  assert.equal(track([n, survivor], current), false)
  assert.equal(n.anchor, 'top')
})
test('single-line edits in code do not use Markdown similarity', () => {
  const n = make('notes.py', doc('before', 'foo', 'after'), 2)
  track([n], doc('before', 'bar', 'after'))
  assert.ok(n.detached)
})

test('a shared prefix at the beginning of a block replacement cannot pin the old heading', () => {
  const initial = doc('#### Original', 'middle', 'tail')
  const n = make(file, initial, 1)
  const current = doc('#### Replacement', 'new intro', '### Original')
  track([n], current, [
    {
      range: { start: { line: 0, character: 5 }, end: { line: 2, character: 4 } },
      text: 'Replacement\nnew intro\n### Original',
    },
  ])
  assert.equal(n.line, 3)
  assert.ok(!n.detached)
})
test('upgrading a legacy Markdown note expands context once and preserves all its content', () => {
  const src = doc(...old)
  const n = make(file, src, 7)
  n.context = n.context!.split('.').slice(0, 4).join('.')
  n.description = 'unchanged'
  assert.equal(track([n], src), true)
  assert.equal(n.context!.split('.').length, 16)
  assert.equal(n.line, 7)
  assert.equal(n.description, 'unchanged')
  assert.equal(track([n], src), false)
})
test('a Markdown code fence label does not attach to a literal word in a different paragraph', () => {
  const n = make(file, doc('```text', 'a', '```'), 1)
  track([n], doc('topic', 'text', 'end'))
  assert.ok(n.detached)
})
