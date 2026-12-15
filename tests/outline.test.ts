import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { mathPlugin } from '../web/math.ts'
import { headings } from '../web/outline.ts'

const md = new MarkdownIt({ html: false, breaks: true }).use(mathPlugin).disable(['image'])
const outline = (source: string) => headings(md.parse(source, {}))

test('six levels retain source rows, including skipped levels and duplicate names', () => {
  const levels = [1, 2, 3, 4, 5, 6, 2, 5]
  assert.deepEqual(
    outline(levels.map((n) => '#'.repeat(n) + ' 段落').join('\r\n')),
    levels.map((level, row) => ({ level, row, title: '段落' })),
  )
})
test('only real Markdown headings, even in code examples and display formulas', () => {
  const source = [
    '# 标题',
    '',
    '**粗体**',
    '',
    '    # 缩进',
    '~~~js',
    '## 注释',
    '~~~',
    '$$',
    '# 公式',
    '$$',
    '',
    '\\# 转义',
    '#哈希',
    '####### 七',
    '',
    '## 正文',
  ].join('\n')
  assert.deepEqual(outline(source), [
    { row: 0, level: 1, title: '标题' },
    { row: 16, level: 2, title: '正文' },
  ])
})
test('labels use plain text with inline formatting, links, code and TeX', () => {
  const code = '`x_i`'
  assert.deepEqual(outline('# **测试** [链接](https://example.org) ' + code + ' $a$ &amp; B ###'), [
    { row: 0, level: 1, title: '测试 链接 x_i a & B' },
  ])
})
test('Setext, quotes, empty and updated headings use their own source positions', () => {
  assert.deepEqual(outline('标题\n===\n\n> ### 引用\n\n##'), [
    { row: 0, level: 1, title: '标题' },
    { row: 3, level: 3, title: '引用' },
    { row: 5, level: 2, title: '无标题' },
  ])
  assert.deepEqual(outline('intro\n\n下一节\n---'), [{ row: 2, level: 2, title: '下一节' }])
  assert.deepEqual(outline('只有文本'), [])
})
