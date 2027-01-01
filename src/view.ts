import * as v from 'vscode'
import { randomBytes } from 'node:crypto'
import { minPanelHeight, type NoteType } from './presentation'

export type ScrollPosition = { left: number; top: number }
export type Initial = {
  scroll?: ScrollPosition
  text: string
  noteType: NoteType
  expanded: boolean
  existing: boolean
  line: number
  startLine?: number
  originalLocation?: string
  edit: boolean
  lineHeight: number
  selection?: number
  status?: string
  snapshot?: unknown
}
export function render(web: v.Webview, root: v.Uri, initial: Initial) {
  const url = (file: string) => web.asWebviewUri(v.Uri.joinPath(root, 'dist', file)).toString()
  const nonce = randomBytes(16).toString('hex')
  // Encode content as data. No note text is parsed as executable HTML.
  const state = Buffer.from(JSON.stringify(initial)).toString('base64')
  return `<!doctype html><html lang="zh-CN"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${web.cspSource};">
    <link rel="stylesheet" href="${url('katex.css')}">
    <link rel="stylesheet" href="${url('editor.css')}">
  </head><body data-initial="${state}">
    <main id="card">
      <aside id="tools">
        <button id="toggleOutline" aria-label="大纲" aria-controls="outline" aria-expanded="false" title="展开大纲">≡</button>
        <button id="line" title="修改行号或范围，例如 18 或 48-62"></button><input id="target" aria-label="行号或范围" placeholder="48-62" maxlength="25" spellcheck="false" hidden>
        <button id="remove" aria-label="删除" title="删除笔记"><svg viewBox="0 0 16 16"><path d="M2 4h12M6 4V2h4v2M4 4l.6 10h6.8L12 4M6.5 6v5.5M9.5 6v5.5"/></svg></button>
        <button id="fold" aria-label="收起" title="保存并收起 (Esc)"><svg viewBox="0 0 16 16"><path d="m3 10 5-5 5 5"/></svg></button>
        <button id="kind"></button>
      </aside>
      <nav id="outline" aria-label="笔记内大纲" hidden></nav>
      <span id="status" aria-live="polite"></span>
      <div id="preview" role="button" tabindex="0" title="点击编辑"><div id="markdown"></div></div><div id="input" hidden></div>
      <div id="notice" role="alert" hidden></div>
    </main>
    <script nonce="${nonce}" src="${url('editor.js')}"></script>
  </body></html>`
}
export function panelHeight(text: string, lineHeight: number) {
  // Only explicit line breaks contribute rows. Reserve room for the vertical tools.
  return Math.min(14, Math.max(Math.ceil(minPanelHeight / lineHeight), text.split('\n').length + 1))
}
