import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { lineBreaks } from '../web/breaks.ts'
import { mathPlugin } from '../web/math.ts'
import { headings } from '../web/outline.ts'

const md = new MarkdownIt({ html: false, breaks: true }).use(mathPlugin).use(lineBreaks)

test('bare br variants create real breaks inside a single Markdown table row', () => {
  const html = md.render(
    '| 属性 | 划分<br>取值 |\n| --- | --- |\n| 色泽 | 青绿<br>乌黑<br/>浅白 |\n| 根蒂 | 蜷缩<BR />稍蜷<Br>硬挺 |',
  )
  assert.match(html, /<th>划分<br>取值<\/th>/)
  assert.match(html, /<td>青绿<br>乌黑<br>浅白<\/td>/)
  assert.match(html, /<td>蜷缩<br>稍蜷<br>硬挺<\/td>/)
  assert.equal(html.match(/<tr>/g)?.length, 3)
})
test('breaks adjacent to inline formulas and emphasis leave their formatting intact', () => {
  const html = md.renderInline('**分组**<br>$1$<br>$2 - \\frac{3}{4} L_3$<BR/>$0$')
  assert.equal(html.match(/class="katex"/g)?.length, 3)
  assert.equal(html.match(/<br>/g)?.length, 3)
  assert.match(html, /<strong>分组<\/strong><br>/)
  assert.match(html, /class="mfrac"/)
})
test('explicit breaks, source lines and blank display lines are distinct', () => {
  assert.equal(
    md.renderInline('a<br><br />b\nc  \nd'),
    'a<br><br>b<br data-source-break>c<br data-source-break>d',
  )
  assert.equal(headings(md.parse('## A<br>B', {}))[0].title, 'A B')
})
test('code, escaped examples and HTML entities stay literal', () => {
  const html = md.render('`a<br>b` and \\<br> and &lt;br&gt;\n\n```html\n<BR />\n```')
  assert.doesNotMatch(html, /<br\b/i)
  assert.equal(html.match(/&lt;br&gt;/g)?.length, 3)
  assert.match(html, /&lt;BR \/&gt;/)
})
test('the inline rule never enables raw HTML, attributes or multiline tags', () => {
  const html = md.render(
    '<br onclick="alert(1)"> <br/ > <bravo> <br\n/> <script>alert(0)</script> <img src="x">',
  )
  assert.doesNotMatch(html, /<br>|<br onclick|<bravo|<script|<img/i)
  assert.match(html, /&lt;br onclick=/)
  assert.match(html, /&lt;script&gt;/)
})
