import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { mathPlugin, formulaAt } from '../web/math.ts'

const md = new MarkdownIt({ html: false, breaks: true }).use(mathPlugin)
const count = (html: string) => (html.match(/class="katex"/g) ?? []).length

test('display math parses backslashes before Markdown escapes them', () => {
  const text = String.raw`\[
b_{\text{树}}=7000/10000=0.70
\]

\[
b_{\text{行李箱}}=200/10000=0.02
\]`
  const html = md.render(text)
  assert.equal(count(html), 2)
  assert.match(html, /<msub>/)
  assert.match(html, /<mtext>树<\/mtext>/)
  assert.match(html, /<mtext>行李箱<\/mtext>/)
  assert.match(html, /class="math-block" data-row="4"/)
})
test('paren, dollar and double dollar forms work inside prose and on lines', () => {
  const src = '值为$y_i$，也写作 \\(y_i\\)。\n\n$$\n\\frac{1}{2}\n$$\n\n$$x=2$$'
  assert.equal(count(md.render(src)), 4)
  assert.equal(formulaAt(src, 2)?.tex, 'y_i')
})
test('code, currency, escaped dollars and incomplete math stay literal', () => {
  const text = '价格 $10 和 $20。\\$x\\$\n\n' + '`$x$`\n\n```tex\n\\[x\\]\n$$y$$\n```\n\n\\[unfinished'
  assert.equal(count(md.render(text)), 0)
})
test('broken and untrusted TeX cannot create active HTML', () => {
  const html = md.render(
    '$$\\badcmd{<script>alert(1)</script>}$$\n\n$\\href{javascript:alert(1)}{x}$\n\n$\\includegraphics{https://example.com/img}$',
  )
  assert.doesNotMatch(html, /<script|<img |<a href=/i)
  assert.match(html, /badcmd/)
})
