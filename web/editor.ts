import {
  EditorView,
  Decoration,
  ViewPlugin,
  placeholder,
  keymap,
  WidgetType,
  type ViewUpdate,
  type DecorationSet,
} from '@codemirror/view'
import { EditorSelection, EditorState, Prec, type Range } from '@codemirror/state'
import { syntaxTree, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  indentWithTab,
  insertNewlineAndIndent,
} from '@codemirror/commands'
import { tags } from '@lezer/highlight'
import { markdown, markdownLanguage, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { javascriptLanguage } from '@codemirror/lang-javascript'
import { pythonLanguage } from '@codemirror/lang-python'
import { jsonLanguage } from '@codemirror/lang-json'
import { cppLanguage } from '@codemirror/lang-cpp'
import MarkdownIt from 'markdown-it'
import { mathPlugin } from './math'
import { lineBreaks } from './breaks'
import { liveMath } from './live-math'
import { fitEditorWidth } from './viewport'
import hljs from 'highlight.js/lib/core'
import python from 'highlight.js/lib/languages/python'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import cpp from 'highlight.js/lib/languages/cpp'
import type { Initial } from '../src/view'
import { label } from '../src/lines'
import { colors, nextType, minPanelHeight } from '../src/presentation'
import { Outline } from './outline'
declare function acquireVsCodeApi(): { postMessage: (arg: unknown) => void }
const api = acquireVsCodeApi()
const $ = (id: string) => document.getElementById(id)!
const post = (type: string, data: Record<string, unknown> = {}) => api.postMessage({ type, ...data })
const init: Initial = JSON.parse(
  new TextDecoder().decode(
    Uint8Array.from(atob(document.body.dataset.initial!), (c) => c.charCodeAt(0)),
  ),
)
delete document.body.dataset.initial
fitEditorWidth()
const input = $('input'),
  preview = $('preview'),
  line = $('line'),
  target = $('target') as HTMLInputElement
let editor: EditorView | undefined, noticeTimer: number, deleteTimer: number
let activated = false,
  resizing = false,
  resizeTimer = 0
const historyFields = { history: historyField }
function cancel() {
  if (resizing) {
    resizing = false
    post('cancelResize')
  }
}
function fit() {
  clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    if (!activated || !editor?.hasFocus || editor.composing || resizing) return
    const needed = editor.contentDOM.scrollHeight + 15
    if (needed <= innerHeight + 2 || innerHeight >= 14 * init.lineHeight) return
    resizing = true
    post('grow', {
      rows: Math.min(14, Math.ceil(needed / init.lineHeight) + 1),
      text: value(),
      snapshot: editor.state.toJSON(historyFields),
    })
  }, 420)
}
for (const action of ['compositionstart', 'pointerdown', 'keydown', 'beforeinput'])
  document.addEventListener(action, cancel, true)
let finishing = false
function finish() {
  if (finishing) return
  finishing = true
  clearTimeout(resizeTimer)
  cancel()
  post('close', { text: value() })
}
function rememberPosition() {
  if (!activated || finishing) return
  const pane = editor?.scrollDOM ?? preview
  post('position', {
    left: pane.scrollLeft,
    top: pane.scrollTop,
    selection: editor?.state.selection.main.head,
  })
}
window.addEventListener('blur', () => {
  rememberPosition()
  cancel()
  if (activated && !finishing) post('leave', { text: value() })
})
window.addEventListener('focus', () => {
  if (activated && !finishing) post('focus')
})
document.addEventListener('compositionend', fit)
// The editor and preview each have a single scrolling surface. Keep the
// toolbar fixed. overflow-x:hidden still supports scrolling by script.
$('card').addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.metaKey) return
    const pane = editor?.scrollDOM ?? preview
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)
    if (!horizontal) return
    const unit = e.deltaMode === 1 ? init.lineHeight : e.deltaMode === 2 ? pane.clientWidth : 1
    const distance = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    if (!distance) return
    e.preventDefault()
    e.stopPropagation()
    pane.scrollLeft += distance * unit
  },
  { passive: false, capture: true },
)
const value = () => editor?.state.doc.toString() ?? init.text
const updateLine = () => {
  line.textContent = label(init) + (init.originalLocation ? '?' : '')
  line.title = init.originalLocation
    ? '临时位置，原 ' + init.originalLocation + '。点击行号并按 Enter 确认，或输入其他行号。'
    : '修改行号或范围，例如 18 或 48-62'
  target.hidden = true
  line.hidden = false
}
updateLine()
function notice(s: string) {
  const note = $('notice')
  clearTimeout(noticeTimer)
  note.textContent = s
  note.hidden = false
  noticeTimer = window.setTimeout(() => (note.hidden = true), 3000)
}
function status(s: string | undefined) {
  const b = $('status')
  b.classList.toggle('failed', s === 'failed')
  b.textContent = s === 'failed' ? '未同步' : s === 'saving' ? '·' : ''
  b.title = s === 'failed' ? '草稿已保留，点击重试' : ''
}
status(init.status)
$('status').onclick = () => post('retry')
$('fold').onclick = finish
const kind = $('kind')
const toggle = $('toggleOutline')
const nav = $('outline')
// Clicking either control while typing should keep Enter in the editor.
for (const button of [kind, toggle]) button.onmousedown = (e) => e.preventDefault()
function paintKind() {
  kind.textContent = init.noteType
  kind.title = '类型 ' + init.noteType + '，点击切换为 ' + nextType(init.noteType)
  kind.setAttribute('aria-label', kind.title)
  $('card').style.setProperty('--kind', colors[init.noteType])
}
paintKind()
kind.onclick = () => {
  init.noteType = nextType(init.noteType)
  paintKind()
  post('cycle')
}
const outline = new Outline(nav, (row) => {
  if (editor) {
    const pos = editor.state.doc.line(Math.min(editor.state.doc.lines, row + 1)).from
    editor.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 3, x: 'start', xMargin: 0 }),
    })
    editor.focus()
    return
  }
  const heading = preview.querySelector<HTMLElement>('[data-row="' + row + '"]:is(h1,h2,h3,h4,h5,h6)')
  if (!heading) return
  preview.scrollLeft = 0
  preview.scrollTop += heading.getBoundingClientRect().top - preview.getBoundingClientRect().top - 5
  jumpTop = preview.scrollTop
  preview.focus({ preventScroll: true })
})
let outlineTimer = 0
function updateOutline() {
  if (nav.hidden || !editor) return
  outline.load(md.parse(value(), {}))
  outline.select(editor.state.doc.lineAt(editor.state.selection.main.head).number - 1)
}
function expandOutline(expanded: boolean) {
  const opening = expanded && nav.hidden
  nav.hidden = !expanded
  toggle.setAttribute('aria-expanded', String(expanded))
  toggle.title = expanded ? '收起大纲' : '展开大纲'
  if (opening) {
    if (editor) updateOutline()
    else previewSection()
  }
}
toggle.onclick = () => {
  expandOutline(nav.hidden)
  post('outline', { expanded: !nav.hidden })
}
function updateTools(text: string) {
  ;($('remove') as HTMLButtonElement).disabled = !init.existing && !text.trim()
}
updateTools(init.text)
$('remove').onclick = () => {
  const b = $('remove')
  if (b.classList.contains('confirm')) {
    finishing = true
    post('delete')
    return
  }
  const icon = b.firstChild!
  b.replaceChildren('确认删除')
  b.classList.add('confirm')
  clearTimeout(deleteTimer)
  deleteTimer = window.setTimeout(() => {
    b.replaceChildren(icon)
    b.classList.remove('confirm')
  }, 2800)
}
line.onclick = () => {
  target.value = label(init).slice(1)
  line.hidden = true
  target.hidden = false
  target.focus()
  target.select()
}
target.onkeydown = (e) => {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.stopPropagation()
    e.preventDefault()
    post('move', { value: target.value, text: value() })
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    updateLine()
    editor?.focus()
  }
}
target.onblur = updateLine
// Intercept before CodeMirror's Markdown Enter handler and VS Code's shortcuts.
// Let the IME commit its candidate, and keep Enter local to the line field.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.target === target || e.isComposing || e.keyCode === 229 || editor?.composing) return
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    if (
      e.key === 'Enter' &&
      (!editor || !editor.hasFocus || !(e.target instanceof Node) || !input.contains(e.target))
    )
      return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') finish()
    else if (editor) insertNewlineContinueMarkup(editor) || insertNewlineAndIndent(editor)
  },
  true,
)
const style = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword],
    color: 'var(--vscode-symbolIcon-keywordForeground,#cc93df)',
  },
  {
    tag: [tags.string, tags.special(tags.string)],
    color: 'var(--vscode-debugTokenExpression-string,#d49a7a)',
  },
  {
    tag: [tags.number, tags.bool, tags.null],
    color: 'var(--vscode-debugTokenExpression-number,#9cbcec)',
  },
  { tag: tags.comment, color: 'var(--vscode-editorLineNumber-foreground)', fontStyle: 'italic' },
  {
    tag: [tags.className, tags.function(tags.variableName)],
    color: 'var(--vscode-symbolIcon-functionForeground,#daba77)',
  },
  { tag: tags.link, color: 'var(--vscode-textLink-foreground)' },
])
class Bullet extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const el = document.createElement('span')
    el.textContent = '•'
    el.className = 'bullet'
    return el
  }
}
const bullet = new Bullet()
function markup(view: EditorView): DecorationSet {
  const state = view.state,
    doc = state.doc,
    sel = state.selection.main
  const ranges: Range<Decoration>[] = []
  const mark = (a: number, b: number, cls: string) => {
    if (a < b) ranges.push(Decoration.mark({ class: cls }).range(a, b))
  }
  const row = (start: number, cls: string) =>
    ranges.push(Decoration.line({ class: cls }).range(doc.lineAt(start).from))
  const tree = syntaxTree(state)
  tree.iterate({
    enter(ref) {
      const { name, from, to } = ref
      if (
        name === 'InlineCode' ||
        name === 'StrongEmphasis' ||
        name === 'Emphasis' ||
        name === 'Strikethrough'
      ) {
        const open = ref.node.firstChild,
          end = ref.node.lastChild
        if (!open || !end || open === end || open.to > end.from) return
        const reveal = sel.head > from && sel.head < to
        mark(
          open.to,
          end.from,
          {
            InlineCode: 'inline-code',
            StrongEmphasis: 'bold',
            Emphasis: 'italic',
            Strikethrough: 'strike',
          }[name],
        )
        for (const m of [open, end]) {
          if (reveal) mark(m.from, m.to, 'syntax')
          else ranges.push(Decoration.replace({}).range(m.from, m.to))
        }
      } else if (name === 'FencedCode' || name === 'CodeBlock') {
        const first = doc.lineAt(from).number,
          last = doc.lineAt(to).number
        for (let l = first; l <= last; l++) row(doc.line(l).from, 'code-row')
      } else if (name === 'ListMark') {
        if (/^[-+*]$/.test(doc.sliceString(from, to)) && sel.head !== from && sel.head !== to)
          ranges.push(Decoration.replace({ widget: bullet }).range(from, to))
        else mark(from, to, 'list-mark')
      } else if (name === 'HeaderMark') mark(from, to, 'syntax')
      else if (name === 'QuoteMark') {
        row(from, 'quote')
        mark(from, to, 'syntax')
      } else if (name.startsWith('ATXHeading')) row(from, 'heading')
      else if (name === 'CodeInfo' || (name === 'CodeMark' && ref.node.parent?.name === 'FencedCode'))
        mark(from, to, 'syntax')
    },
  })
  return Decoration.set(ranges, true)
}
const live = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = markup(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState))
        this.decorations = markup(u.view)
    }
  },
  { decorations: (p) => p.decorations },
)
const languages: Record<string, typeof pythonLanguage> = {
  py: pythonLanguage,
  python: pythonLanguage,
  js: javascriptLanguage,
  javascript: javascriptLanguage,
  json: jsonLanguage,
  cpp: cppLanguage,
  c: cppLanguage,
}
function edit(client?: { x: number; y: number; line?: number; column?: number; tex?: string }) {
  if (editor) {
    editor.focus()
    return
  }
  post('edit')
  const left = preview.scrollLeft,
    top = preview.scrollTop
  preview.hidden = true
  input.hidden = false
  const config = {
    extensions: [
      history(),
      placeholder('写笔记…  Enter 换行，Esc 收起'),
      syntaxHighlighting(style),
      markdown({
        base: markdownLanguage,
        codeLanguages: (info) => languages[info.trim().toLowerCase()] ?? null,
      }),
      liveMath,
      live,
      Prec.low(keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab])),
      EditorView.contentAttributes.of({
        'aria-label': 'Markdown 笔记',
        spellcheck: 'false',
        autocapitalize: 'off',
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          cancel()
          const text = u.state.doc.toString()
          updateTools(text)
          if (!nav.hidden) {
            clearTimeout(outlineTimer)
            outlineTimer = window.setTimeout(updateOutline, 100)
          }
          post('change', { text, selection: u.state.selection.main.head })
          fit()
        } else if (u.selectionSet && !nav.hidden) {
          outline.select(u.state.doc.lineAt(u.state.selection.main.head).number - 1)
        }
      }),
    ],
  }
  // A rendered block may have fewer rows than its Markdown (especially math,
  // fenced code and tables). Anchor the click to its source, not a scroll ratio.
  let sourcePos: number | undefined
  if (client?.line !== undefined) {
    const parts = init.text.split('\n')
    sourcePos = parts.slice(0, client.line).reduce((n, s) => n + s.length + 1, 0)
    if (client.column !== undefined) sourcePos += client.column
    else if (client.tex) {
      const found = init.text.indexOf(client.tex, sourcePos)
      if (found >= 0) sourcePos = found
    }
    sourcePos = Math.min(sourcePos, init.text.length)
  }
  const state = init.snapshot
    ? EditorState.fromJSON(init.snapshot, config, historyFields)
    : EditorState.create({
        ...config,
        doc: init.text,
        selection: EditorSelection.cursor(
          Math.min(sourcePos ?? init.selection ?? init.text.length, init.text.length),
        ),
      })
  editor = new EditorView({ parent: input, state })
  editor.contentDOM.addEventListener('focus', fit)
  editor.scrollDOM.addEventListener('scroll', rememberPosition)
  fit()
  if (activated) editor.focus()
  if (client) {
    editor.scrollDOM.scrollLeft = left
    if (sourcePos === undefined) editor.scrollDOM.scrollTop = top
    else {
      const block = editor.lineBlockAt(sourcePos)
      const offset = client.y - editor.scrollDOM.getBoundingClientRect().top
      editor.scrollDOM.scrollTop = block.top - offset + init.lineHeight / 2
    }
    const pos = editor.posAtCoords(client, false)
    const row = sourcePos === undefined ? undefined : editor.state.doc.lineAt(sourcePos)
    const anchor =
      sourcePos !== undefined &&
      (client.tex || client.column !== undefined || row?.number !== editor.state.doc.lineAt(pos).number)
        ? sourcePos
        : pos
    editor.dispatch({ selection: { anchor }, scrollIntoView: true })
  }
}
function markdownParser() {
  hljs.registerLanguage('python', python)
  hljs.registerLanguage('javascript', javascript)
  hljs.registerLanguage('json', json)
  hljs.registerLanguage('cpp', cpp)
  const md = new MarkdownIt({
    html: false,
    breaks: true,
    linkify: false,
    highlight: (s, lang) => {
      return lang && hljs.getLanguage(lang)
        ? hljs.highlight(s, { language: lang, ignoreIllegals: true }).value
        : ''
    },
  })
  md.use(mathPlugin).use(lineBreaks)
  md.core.ruler.after('inline', 'note_source_rows', (state) => {
    for (const t of state.tokens)
      if (t.map && (t.nesting === 1 || t.type === 'fence' || t.type === 'code_block')) {
        t.attrSet('data-row', String(t.map[0] + (t.type === 'fence' ? 1 : 0)))
      }
  })
  md.disable(['image'])
  md.renderer.rules.link_open = () => '<span class="link">'
  md.renderer.rules.link_close = () => '</span>'
  return md
}
const md = markdownParser()
let sections: HTMLElement[] = []
let jumpTop: number | undefined
function previewSection() {
  if (editor || nav.hidden || jumpTop === preview.scrollTop) return
  // A jump near the end can be clamped by scrollHeight. Keep the clicked
  // heading selected until the reader actually scrolls to a different row.
  jumpTop = undefined
  const top = preview.getBoundingClientRect().top + 7
  let from = 0,
    to = sections.length
  while (from < to) {
    const mid = Math.floor((from + to) / 2)
    if (sections[mid].getBoundingClientRect().top <= top) from = mid + 1
    else to = mid
  }
  outline.select(Number(sections[from - 1]?.dataset.row ?? -1))
}
function read() {
  const body = $('markdown')
  const env = {}
  const tokens = md.parse(init.text, env)
  body.innerHTML = md.renderer.render(tokens, md.options, env)
  sections = [...body.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')]
  outline.load(tokens)
  preview.addEventListener('scroll', previewSection)
  preview.addEventListener('scroll', rememberPosition)
  if (!body.textContent) body.textContent = '点击编辑…'
  preview.addEventListener('click', (e) => {
    if (window.getSelection()?.toString()) return
    const el = e.target instanceof Element ? e.target : undefined
    const block = el?.closest<HTMLElement>('[data-row]')
    const tex = el?.closest('.katex')?.querySelector('annotation')?.textContent ?? undefined
    let line: number | undefined, column: number | undefined
    if (block) {
      line = Number(block.dataset.row)
      if (block.matches('p, li') && !tex) {
        for (const br of block.querySelectorAll('br[data-source-break]')) {
          if (br.getBoundingClientRect().bottom <= e.clientY) line++
        }
      } else if (block.matches('code, pre') && !tex) {
        const h = parseFloat(getComputedStyle(block).lineHeight) || init.lineHeight
        line += Math.max(0, Math.floor((e.clientY - block.getBoundingClientRect().top) / h))
      }
      // Several visual lines may map to one source row. Prefer the exact
      // clicked text if it is unambiguous within that Markdown row.
      if (!tex && block.querySelector('br:not([data-source-break])')) {
        const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY)
        if (caret?.offsetNode instanceof Text && block.contains(caret.offsetNode)) {
          const text = caret.offsetNode.data
          const raw = init.text.split('\n')[line] ?? ''
          const start = raw.indexOf(text)
          if (text.trim() && start >= 0 && start === raw.lastIndexOf(text)) column = start + caret.offset
        }
      }
    }
    edit({ x: e.clientX, y: e.clientY, line, column, tex })
  })
  preview.onkeydown = (e) => {
    if (e.key === 'Enter') edit()
  }
  function measure() {
    if (editor || finishing) return
    post('measure', {
      rows: Math.max(
        Math.ceil(minPanelHeight / init.lineHeight),
        Math.ceil((body.offsetHeight + 14) / init.lineHeight),
      ),
    })
  }
  requestAnimationFrame(() => void document.fonts.ready.then(measure))
}
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'activated' || m.type === 'outline') expandOutline(m.expanded)
  if (m.type === 'activated') {
    activated = true
    document.body.style.visibility = ''
    if (init.scroll) (editor?.scrollDOM ?? preview).scrollTo(init.scroll.left, init.scroll.top)
    if (!editor && !m.passive) preview.focus({ preventScroll: true })
    if (m.focus) {
      editor?.focus()
      fit()
    }
  }
  if (m.type === 'resumed') {
    resizing = false
    fit()
  }
  if (m.type === 'prefix' && editor && m.text)
    editor.dispatch({ changes: { from: 0, insert: m.text }, selection: { anchor: m.text.length } })
  if (m.type === 'restore' && editor && !value().trim())
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: m.text } })
  if (m.type === 'line') {
    init.originalLocation = m.originalLocation
    init.startLine = m.startLine
    init.line = m.line
    updateLine()
  }
  if (m.type === 'error') {
    notice(m.text)
    target.select()
  }
  if (m.type === 'status') status(m.status)
})
if (init.snapshot) document.body.style.visibility = 'hidden'
if (init.edit) edit()
else read()
expandOutline(init.expanded)
post('ready')
