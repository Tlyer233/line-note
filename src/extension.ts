import * as v from 'vscode'
import { make, move, track, stageText, type Note } from './model'
import { label, parseLines, selected, type Span } from './lines'
import { Store } from './storage'
import { render, panelHeight, type ScrollPosition } from './view'
import { Gutter } from './gutter'
import { placements, visibleSpan } from './placement'
import { minPanelHeight, noteType, nextType } from './presentation'

const { workspace: ws, window: win, commands } = v
type Native = { thread: v.CommentThread; input?: v.TextDocument }
type FileState = {
  doc: v.TextDocument
  store: Store
  markers: Map<string, v.CommentThread>
  anchorDirty: boolean
  box?: Box
  paused?: Paused
}
type Box = {
  data: FileState
  note: Note
  view: v.WebviewEditorInset
  edit: boolean
  native?: Native
  selection?: number
  status?: string
  lineHeight: number
  original: string
  draft: string
  scroll?: ScrollPosition
  collapse?: NodeJS.Timeout
  pending?: v.WebviewEditorInset
}
type Paused = Pick<Box, 'note' | 'edit' | 'original' | 'draft' | 'selection' | 'scroll' | 'status'>
type LineArg = { uri: v.Uri; lineNumber: number }
let ctx: v.ExtensionContext
let controller: v.CommentController | undefined
const files = new Map<string, FileState>()
const loading = new Map<string, Promise<FileState | undefined>>()
const handled = new WeakSet<v.CommentThread>()
let lastEditor: v.TextEditor | undefined
let enabled = false
let closed = false
let lastProviderCall = 0
let checkTimer: NodeJS.Timeout | undefined
const key = (doc: v.TextDocument) => doc.uri.toString()
// One expandable view per source URI, including when a file is split twice.
let focusTarget: Box | undefined
let highlight: v.TextEditorDecorationType
let ranges: v.TextEditorDecorationType
let recovery: v.StatusBarItem
const gutter = new Gutter()
const outlineExpanded = () => ws.getConfiguration('lineNote').get('outlineExpanded', false)
function broadcastOutline() {
  const expanded = outlineExpanded()
  for (const { box } of files.values()) if (box) post(box, { type: 'outline', expanded })
}
const exists = (box: Box) => box.data.box === box
const report = (e: unknown) => void win.showErrorMessage('Line Note · ' + (e as Error).message)
const ownInput = (d?: v.TextDocument) => d?.uri.scheme === 'comment' && d.uri.authority === 'line-note'
function source(d?: v.TextDocument) {
  if (!d || !['file', 'vscode-remote'].includes(d.uri.scheme)) return
  const f = ws.getWorkspaceFolder(d.uri)
  if (f && !d.uri.path.slice(f.uri.path.length).split('/').includes('.line-note')) return f
}
function findEditor(uri: v.Uri) {
  const matches = (e?: v.TextEditor) => e?.document.uri.toString() === uri.toString()
  const editors = win.visibleTextEditors
  return (
    editors.find((e) => matches(e) && e === win.activeTextEditor) ||
    editors.find((e) => matches(e) && e === lastEditor) ||
    editors.find(matches)
  )
}
function detached(data: FileState) {
  return data.store.notes.filter((n) => n.detached)
}
function updateContext() {
  const doc = win.activeTextEditor?.document
  const f = enabled && doc && files.get(key(doc))
  const count = f ? detached(f).length : 0
  void commands.executeCommand(
    'setContext',
    'lineNote.hasDetached',
    enabled && [...files.values()].some((file) => detached(file).length > 0),
  )
  if (!count) return recovery.hide()
  recovery.text = '$(comment-discussion) 待确认 ' + count
  recovery.show()
}
function confirmedAt(f: FileState, line: number) {
  return allNotes(f).find((n) => !n.detached && n.line === line)
}
function allNotes(f: FileState) {
  const current = f.box ?? f.paused
  const all = [...f.store.notes]
  if (current && !all.includes(current.note)) all.push(current.note)
  return all
}
function display(f: FileState, n: Note) {
  let line = n.line
  if (n.detached) {
    for (const [row, group] of placements(allNotes(f), f.doc.lineCount)) {
      if (group.includes(n)) {
        line = row
        break
      }
    }
  }
  return {
    ...visibleSpan(n, Math.min(line, f.doc.lineCount)),
    originalLocation: n.detached ? label(n) : undefined,
  }
}

function syncLocation(f: FileState) {
  const b = f.box
  if (!b) return
  const location = display(f, b.note)
  if (location.line !== b.view.line + 1) present(f, b.note, b.view.editor, b.edit, undefined, b)
  else {
    markRange(b)
    post(b, { type: 'line', ...location })
  }
}
let refreshTimer: NodeJS.Timeout | undefined
// Native comment ranges and glyphs are cached independently, and a remote
// editor may have taken its first snapshot before the JSON read completed.
function invalidateRanges() {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    if (!closed && controller?.commentingRangeProvider)
      controller.commentingRangeProvider = controller.commentingRangeProvider
  }, 120)
}
function markers(f: FileState) {
  if (!controller || !enabled || f.doc.isClosed) return
  const active = new Set<string>()
  const hints: v.DecorationOptions[] = []
  for (const [line, group] of placements(f.store.notes, f.doc.lineCount)) {
    const n = group[0]
    active.add(n.id)
    const row = line - 1
    const range = new v.Range((!n.detached && n.startLine ? n.startLine : line) - 1, 0, row, 0)
    const title =
      group.length > 1
        ? group.length + ' 条笔记，点击选择'
        : n.detached
          ? '临时位置，原 ' + label(n) + ' · 点击笔记行号确认'
          : n.startLine
            ? label(n)
            : ' '
    if (title.trim()) {
      hints.push({ range: f.doc.lineAt(row).range, hoverMessage: 'Line Note · ' + title })
    }
    let t = f.markers.get(n.id)
    const text = n.description.trim().split('\n', 1)[0].slice(0, 90) || '笔记'
    if (!t) {
      t = controller.createCommentThread(f.doc.uri, range, [])
      t.contextValue = 'line-note'
      t.label = ' '
      t.canReply = false
      t.collapsibleState = v.CommentThreadCollapsibleState.Collapsed
      f.markers.set(n.id, t)
      invalidateRanges()
    }
    if (!t.range?.isEqual(range)) t.range = range
    if (t.label !== title) t.label = title
    if (t.comments[0]?.body !== text)
      t.comments = [{ author: { name: 'Line Note' }, body: text, mode: v.CommentMode.Preview }]
  }
  for (const ed of win.visibleTextEditors) if (ed.document === f.doc) ed.setDecorations(ranges, hints)
  gutter.paint(f.doc, allNotes(f))
  for (const [id, t] of f.markers)
    if (!active.has(id)) {
      f.markers.delete(id)
      t.dispose()
      invalidateRanges()
    }
}
function markRange(b: Box, show = true) {
  const n = b.note
  if (!win.visibleTextEditors.includes(b.view.editor)) return
  const area =
    show && n.startLine && !n.detached
      ? [new v.Range(n.startLine - 1, 0, n.line - 1, b.data.doc.lineAt(n.line - 1).text.length)]
      : []
  b.view.editor.setDecorations(highlight, area)
}
function clearMarkers(f: FileState) {
  gutter.paint(f.doc, [])
  for (const ed of win.visibleTextEditors) if (ed.document === f.doc) ed.setDecorations(ranges, [])
  for (const t of f.markers.values()) t.dispose()
  f.markers.clear()
}

async function ensure(doc: v.TextDocument) {
  const folder = source(doc),
    k = key(doc)
  if (!enabled || !folder || doc.isClosed) return
  const found = files.get(k)
  if (found) {
    if (found.doc !== doc) {
      found.doc = doc
      if (track(found.store.notes, doc)) found.store.changed()
      updateContext()
    }
    markers(found)
    return found
  }
  const pendingLoad = loading.get(k)
  if (pendingLoad) return pendingLoad
  const waiting = (async () => {
    const store = new Store(ctx.workspaceState, folder, doc)
    await store.load()
    if (doc.isClosed || !enabled) return
    const f: FileState = { doc, store, markers: new Map(), anchorDirty: false }
    files.set(k, f)
    store.onRebase = (changed) => {
      if (f.doc.isClosed || files.get(k) !== f) return
      track(f.store.notes, f.doc)
      // A disk change can move, replace or remove a visible note. Its webview
      // must not post the old text back into the newly merged model on blur.
      const b = f.box
      if (b && changed.has(b.note.id)) {
        if (!f.store.notes.includes(b.note)) close(b)
        else {
          b.original = b.draft = b.note.description
          present(f, b.note, b.view.editor, b.edit, undefined, b)
        }
      } else syncLocation(f)
      if (f.paused && changed.has(f.paused.note.id)) {
        const n = f.paused.note
        if (!f.store.notes.includes(n)) f.paused = undefined
        else f.paused.original = f.paused.draft = n.description
      }
      markers(f)
      updateContext()
    }
    store.onStatus = (status) => {
      const current = f.box
      if (current) {
        current.status = store.statusFor(current.note.id, status)
        post(current, { type: 'status', status: current.status })
      }
      if (f.paused) f.paused.status = store.statusFor(f.paused.note.id, status)
      if (status === 'saved') {
        markers(f)
        if (f.doc.isClosed) release(f)
      }
    }
    if (track(store.notes, doc)) {
      if (doc.isDirty) f.anchorDirty = true
      else store.changed()
    }
    markers(f)
    updateContext()
    return f
  })()
  loading.set(k, waiting)
  try {
    return await waiting
  } finally {
    loading.delete(k)
  }
}
function release(f: FileState) {
  clearMarkers(f)
  if (!f.store.dirty) {
    f.store.stop()
    files.delete(key(f.doc))
    updateContext()
  }
}
function post(b: Box, msg: unknown) {
  if (exists(b)) void Promise.resolve(b.view.webview.postMessage(msg)).catch(() => {})
}
function disposeNative(b: Box) {
  if (!b.native) return
  const { thread, input } = b.native
  b.native = undefined
  const prefix = input?.getText() ?? ''
  thread.dispose()
  if (prefix) {
    // Persist early characters even if the user switches tabs before the webview boots.
    if (!b.note.description) change(b, prefix)
    post(b, { type: 'prefix', text: prefix })
  }
}
// Blur can mean the sidebar, a terminal, the outline of another note, or even
// another application. Save in all cases. Only a mouse action in the source
// editor can schedule an automatic collapse.
function saveOnBlur(b: Box) {
  if (focusTarget === b) focusTarget = undefined
  if (!b.draft.trim() && b.note.description.trim()) {
    b.draft = b.note.description
    post(b, { type: 'restore', text: b.draft })
  }
  void b.data.store.flush()
}
function sourceClicked(b: Box) {
  if (b.collapse) return
  cancelResize(b)
  // Allow a pending blur message or a gutter toggle to finish first.
  b.collapse = setTimeout(() => close(b), 100)
}
function close(b: Box, remove = true) {
  if (!exists(b)) return
  disposeNative(b)
  clearTimeout(b.collapse)
  markRange(b, false)
  if (focusTarget === b) focusTarget = undefined
  b.data.box = undefined
  if (!b.data.store.notes.includes(b.note)) gutter.paint(b.data.doc, b.data.store.notes)
  b.pending?.dispose()
  if (remove) b.view.dispose()
  void b.data.store.flush()
}
function hasTab(f: FileState) {
  return win.tabGroups.all.some((group) =>
    group.tabs.some(
      ({ input }) => input instanceof v.TabInputText && input.uri.toString() === key(f.doc),
    ),
  )
}
// VS Code destroys the inset when a tab is hidden. Remember only the reading
// or editing state, without retaining a disposed editor or an iframe.
function pause(b: Box, remove = true) {
  if (!exists(b)) return
  close(b, remove)
  if (b.collapse || !enabled || b.data.doc.isClosed || !hasTab(b.data)) return
  const { note, edit, original, draft, selection, scroll, status } = b
  b.data.paused = { note, edit, original, draft, selection, scroll, status }
}
function lineHeightOf(editor: v.TextEditor) {
  const conf = ws.getConfiguration('editor', editor.document)
  const h = conf.get<number>('lineHeight') || 0,
    font = conf.get<number>('fontSize') || 14
  return h >= 8 ? h : Math.round(font * (h > 0 ? h : process.platform === 'darwin' ? 1.5 : 1.35))
}
function inset(editor: v.TextEditor, line: number, rows: number) {
  return win.createWebviewTextEditorInset(editor, line - 1, rows, {
    enableScripts: true,
    enableCommandUris: false,
    enableForms: false,
    localResourceRoots: [v.Uri.joinPath(ctx.extensionUri, 'dist')],
  })
}
function listen(b: Box, view: v.WebviewEditorInset) {
  view.onDidDispose(() => {
    if (b.view === view) pause(b, false)
  })
  view.webview.onDidReceiveMessage((msg) => {
    if (b.view !== view || !exists(b)) return
    try {
      receive(b, msg)
    } catch (e) {
      post(b, { type: 'error', text: (e as Error).message })
    }
  })
}
function cancelResize(b: Box) {
  if (!b.pending) return
  const aborted = b.pending
  b.pending = undefined
  aborted.dispose()
  post(b, { type: 'resumed' })
}
// Height is read-only. Keep the original editor alive and focused until the
// replacement has loaded. Cancel the swap on any intervening input or IME event.
function grow(b: Box, rows: number, snapshot: unknown) {
  if (b.pending || !Number.isInteger(rows) || rows <= b.view.height || b.view.height >= 14) return
  const old = b.view
  const next = inset(old.editor, old.line + 1, Math.min(14, rows))
  b.pending = next
  const timer = setTimeout(() => {
    if (b.pending === next) cancelResize(b)
  }, 3500)
  const ready = next.webview.onDidReceiveMessage((m) => {
    if (m?.type !== 'ready' || !exists(b) || b.pending !== next) return
    clearTimeout(timer)
    ready.dispose()
    b.pending = undefined
    b.view = next
    listen(b, next)
    old.dispose()
    post(b, {
      type: 'activated',
      expanded: outlineExpanded(),
      focus: focusTarget === b,
      passive: focusTarget !== b,
    })
  })
  next.onDidDispose(() => {
    clearTimeout(timer)
    if (b.pending === next) b.pending = undefined
  })
  next.webview.html = render(next.webview, ctx.extensionUri, {
    text: b.draft,
    noteType: noteType(b.note.type),
    expanded: outlineExpanded(),
    existing: !!b.original,
    ...display(b.data, b.note),
    edit: true,
    lineHeight: b.lineHeight,
    selection: b.selection,
    status: b.status,
    snapshot,
  })
}
function present(
  f: FileState,
  n: Note,
  editor: v.TextEditor,
  edit: boolean,
  native?: Native,
  previous?: Box,
  height?: number,
) {
  if (editor.document !== f.doc || f.doc.isClosed || !win.visibleTextEditors.includes(editor)) {
    native?.thread.dispose()
    return
  }
  const current = f.box
  if (previous && current !== previous) return
  if (current && current !== previous) close(current)
  const lineHeight = lineHeightOf(editor)
  const paused = f.paused?.note === n ? f.paused : undefined
  const state = previous ?? paused
  const draft = state?.draft ?? n.description
  const rows = height ?? panelHeight(draft, lineHeight)
  const location = display(f, n)
  const view = inset(editor, location.line, rows)
  const b: Box = {
    data: f,
    note: n,
    view,
    edit,
    native,
    original: state?.original ?? n.description,
    draft,
    selection: state?.selection,
    status: f.store.statusFor(n.id, state?.status),
    scroll: state?.scroll,
    lineHeight,
  }
  f.paused = undefined
  f.box = b
  if (!f.store.notes.includes(n)) gutter.paint(f.doc, allNotes(f))
  if (!paused && (!previous || focusTarget === previous)) focusTarget = b
  markRange(b)
  if (previous) {
    clearTimeout(previous.collapse)
    disposeNative(previous)
    previous.pending?.dispose()
    previous.view.dispose()
  }
  listen(b, view)
  view.webview.html = render(view.webview, ctx.extensionUri, {
    text: draft,
    scroll: b.scroll,
    noteType: noteType(n.type),
    expanded: outlineExpanded(),
    existing: !!b.original,
    ...location,
    edit,
    lineHeight,
    selection: b.selection,
    status: b.status,
  })
  // Never leave a template blocking the next click if an inset fails to load.
  if (native)
    setTimeout(() => {
      if (exists(b) && b.native) {
        const value = b.native.input?.getText()
        if (value) change(b, value)
        disposeNative(b)
        report(Error('行内编辑器未能加载，请重新加载窗口。'))
      }
    }, 5000)
}
function change(b: Box, text: string) {
  const { data: f, note: n } = b
  b.draft = text
  const before = f.store.notes.length
  if (!stageText(f.store.notes, n, b.original, text)) return
  if (before !== f.store.notes.length) markers(f)
  f.store.changed()
}
function receive(b: Box, m: any) {
  const { data: f, note: n, view } = b
  if (!m || typeof m !== 'object') return
  switch (m.type) {
    case 'ready':
      disposeNative(b)
      post(b, {
        type: 'activated',
        expanded: outlineExpanded(),
        focus: b.edit && focusTarget === b,
        passive: focusTarget !== b,
      })
      break
    case 'outline':
      if (typeof m.expanded === 'boolean')
        void ws
          .getConfiguration('lineNote')
          .update('outlineExpanded', m.expanded, v.ConfigurationTarget.Global)
          .then(undefined, (err) => {
            broadcastOutline()
            post(b, { type: 'error', text: '无法保存大纲偏好，' + err.message })
          })
      break
    case 'cycle':
      cancelResize(b)
      n.type = nextType(noteType(n.type))
      gutter.paint(f.doc, allNotes(f))
      if (f.store.notes.includes(n)) {
        f.store.changed()
        void f.store.flush()
      }
      break
    case 'leave':
      cancelResize(b)
      if (typeof m.text === 'string') change(b, m.text)
      saveOnBlur(b)
      break
    case 'position':
      if (Number.isFinite(m.left) && Number.isFinite(m.top)) b.scroll = { left: m.left, top: m.top }
      if (Number.isInteger(m.selection) && m.selection >= 0) b.selection = m.selection
      break
    case 'focus':
      focusTarget = b
      clearTimeout(b.collapse)
      b.collapse = undefined
      break
    case 'edit':
      b.edit = true
      break
    case 'grow':
      if (b.edit && !b.collapse && m.text === b.draft) grow(b, m.rows, m.snapshot)
      break
    case 'cancelResize':
      cancelResize(b)
      break
    case 'change':
      cancelResize(b)
      if (typeof m.text === 'string') change(b, m.text)
      if (Number.isInteger(m.selection)) b.selection = m.selection
      break
    case 'close':
      if (typeof m.text === 'string') change(b, m.text)
      close(b)
      break
    case 'move': {
      if (typeof m.value !== 'string') throw Error('需要行号或范围')
      const location = parseLines(m.value)
      if (typeof m.text === 'string') change(b, m.text)
      if (!n.detached && location.line === n.line && location.startLine === n.startLine) {
        post(b, { type: 'line', line: n.line, startLine: n.startLine })
        break
      }
      move(allNotes(f), n, f.doc, location.line, location.startLine)
      if (f.store.notes.includes(n)) {
        f.store.changed()
        void f.store.flush()
      }
      markers(f)
      updateContext()
      const r = new v.Range(n.line - 1, 0, n.line - 1, 0)
      view.editor.revealRange(r, v.TextEditorRevealType.InCenterIfOutsideViewport)
      present(f, n, view.editor, b.edit, undefined, b)
      break
    }
    case 'delete':
      if (f.store.notes.includes(n)) {
        f.store.notes = f.store.notes.filter((x) => x !== n)
        f.store.changed()
      }
      close(b)
      markers(f)
      updateContext()
      break
    case 'measure':
      if (
        !b.edit &&
        !b.collapse &&
        Number.isFinite(m.rows) &&
        Math.min(14, m.rows) !== view.height &&
        m.rows >= 2
      ) {
        present(f, n, view.editor, false, undefined, b, Math.min(14, Math.ceil(m.rows)))
      }
      break
    case 'retry':
      void f.store.flush(true)
      break
  }
}

function toggleLine(f: FileState, editor: v.TextEditor, location: Span, native?: Native, picked?: Note) {
  const { line, startLine } = location
  const current = f.box
  const group = placements(allNotes(f), f.doc.lineCount).get(line) ?? []
  if (picked && !group.includes(picked)) return
  if (!picked && group.length > 1) {
    native?.thread.dispose()
    void win
      .showQuickPick(
        group.map((n) => ({
          label:
            (n.detached ? '? 原 ' : '') +
            label(n) +
            '  ' +
            (n.description.trim().split('\n')[0] || '笔记'),
          detail: n.anchor,
          n,
        })),
        { title: '第 ' + line + ' 行 · 选择笔记', matchOnDetail: true },
      )
      .then((item) => {
        if (item && enabled && !f.doc.isClosed && files.get(key(f.doc)) === f)
          toggleLine(f, editor, { line }, undefined, item.n)
      })
    return
  }
  let n: Note | undefined = picked ?? group[0]
  if (n && startLine !== undefined && display(f, n).startLine !== startLine) {
    native?.thread.dispose()
    void win.showInformationMessage('第 ' + line + ' 行已有笔记，请更换结束行或点击原气泡修改范围。')
    return
  }
  if (current) {
    const same = current.note === n && current.view.editor === editor
    close(current)
    if (same) {
      native?.thread.dispose()
      return
    }
    if (n && !f.store.notes.includes(n)) n = undefined
  }
  present(f, n ?? make(f.store.file, f.doc, line, startLine), editor, !n, native)
}
// VS Code's new-comment widget requests a centered reveal before the extension
// gets the active thread. The comment input document opens just before that
// request, so save the source editor's visible range, scoped to our controller.
type Opening = { ranges: readonly v.Range[]; until: number; applied?: number }
const openings = new WeakMap<v.TextEditor, Opening>()
function beforeComment(d: v.TextDocument) {
  if (!enabled || !ownInput(d) || !/-\d+\.md$/.test(d.uri.path)) return
  const ed = win.activeTextEditor ?? lastEditor
  if (!ed || !source(ed.document) || !ed.visibleRanges.length) return
  const ranges = ed.visibleRanges
  openings.set(ed, { ranges, until: Date.now() + 350 })
  // Queue the original top edge while the native widget is still being
  // constructed. The following ranges event also covers slower hosts.
  ed.revealRange(new v.Range(ranges[0].start, ranges[0].start), v.TextEditorRevealType.AtTop)
}
function keepPosition(ed: v.TextEditor, line?: number) {
  const slot = openings.get(ed)
  if (!slot || Date.now() > slot.until) return
  if (slot.applied !== undefined && line === undefined) return
  const top = ed.visibleRanges[0]?.start
  const rows = slot.ranges,
    origin = rows[0].start
  const bottom = rows[rows.length - 1].end.line
  let target = origin
  if (line !== undefined) {
    // If the last row is clicked, leave just enough room to see the input.
    // Count visible rows, skipping folds at the top of the viewport.
    const space = Math.ceil(minPanelHeight / lineHeightOf(ed))
    let shift = Math.min(space, Math.max(0, line + space - bottom))
    if (bottom < ed.document.lineCount - 1 && shift > 0) {
      for (const range of rows) {
        const length = range.end.line - range.start.line + 1
        if (shift < length) {
          target = new v.Position(range.start.line + shift, 0)
          break
        }
        shift -= length
      }
    }
  }
  if (!top || slot.applied === target.line || top.line === target.line) return
  slot.applied = target.line
  ed.revealRange(new v.Range(target, target), v.TextEditorRevealType.AtTop)
}

// The API exposes the active thread, but no gutter-click event. Observe only our
// own controller in the local UI host. No remote requests are made by this check.
function handleThread() {
  if (!controller || !enabled || closed) return
  const t = controller.activeCommentThread
  if (!t?.range || t.collapsibleState !== v.CommentThreadCollapsibleState.Expanded || handled.has(t))
    return
  const editor = findEditor(t.uri)
  if (!editor) return
  const f = files.get(t.uri.toString())
  if (!f || f.doc.isClosed) return
  const known = [...f.markers].find(([, thread]) => thread === t)
  if (!known && t.comments.length) return
  handled.add(t)
  try {
    if (known) {
      const note = f.store.notes.find((n) => n.id === known[0])
      void Promise.resolve(t.hide())
        .catch(() => {
          t.collapsibleState = v.CommentThreadCollapsibleState.Collapsed
        })
        .finally(() => {
          const released = () => {
            if (
              t.collapsibleState === v.CommentThreadCollapsibleState.Collapsed ||
              closed ||
              f.markers.get(known[0]) !== t
            )
              handled.delete(t)
            else setTimeout(released, 20)
          }
          released()
        })
      if (note) toggleLine(f, editor, { line: display(f, note).line })
    } else {
      keepPosition(editor, t.range.end.line)
      const input = win.activeTextEditor?.document
      const native = { thread: t, input: ownInput(input) ? input : undefined }
      toggleLine(f, editor, selected(t.range), native)
    }
  } catch (e) {
    if (!known) t.dispose()
    report(e)
  }
}
function onText(e: v.TextDocumentChangeEvent) {
  if (!e.contentChanges.length || !enabled) return
  const f = files.get(key(e.document))
  if (!f || f.doc !== e.document) return
  const notes = allNotes(f)
  if (!notes.length) return
  const count = detached(f).length
  // Monaco can move the native glyph to the start of a replacement even if
  // the recovered anchor ends up on its original line. Recreate affected glyphs.
  const structural = e.contentChanges.filter(
    ({ range, text }) => range.start.line !== range.end.line || /[\r\n]/.test(text),
  )
  let reset = false
  if (structural.length) {
    for (const [id, thread] of f.markers) {
      // A temporary marker can be far from its saved anchor.
      const row = thread.range?.end.line
      if (
        row === undefined ||
        !structural.some(({ range }) => range.start.line <= row && range.end.line >= row)
      )
        continue
      f.markers.delete(id)
      thread.dispose()
      reset = true
    }
  }
  const changed = track(notes, f.doc, e.contentChanges)
  if (!changed && !reset && !(count && structural.length)) return
  if (changed && f.store.notes.length) {
    f.anchorDirty = f.doc.isDirty
    if (!f.anchorDirty) f.store.changed()
  }
  markers(f)
  syncLocation(f)
  if (count !== detached(f).length) updateContext()
}
function refresh() {
  if (!enabled) return
  for (const f of files.values())
    if (f.box && !win.visibleTextEditors.includes(f.box.view.editor)) pause(f.box)
  for (const ed of win.visibleTextEditors) {
    if (!source(ed.document)) continue
    void ensure(ed.document)
      .then((f) => {
        if (!enabled || !f?.paused || f.box || !win.visibleTextEditors.includes(ed)) return
        const { note, edit } = f.paused
        present(f, note, ed, edit)
      })
      .catch(report)
  }
}
function off() {
  enabled = false
  for (const f of files.values()) {
    if (f.box) close(f.box)
    f.paused = undefined
    clearMarkers(f)
    void f.store.flush()
  }
  controller?.dispose()
  controller = undefined
  updateContext()
}
// During an SSH connection a newly started extension host can clear registered
// comment controllers. Use one round trip to confirm registration, then repair
// it once if no visible file was queried. Do not interrupt an open editor.
function verifyProvider() {
  if (!v.env.remoteName || !enabled || !win.visibleTextEditors.some((e) => source(e.document))) return
  clearTimeout(checkTimer)
  const started = Date.now()
  invalidateRanges()
  checkTimer = setTimeout(() => {
    if (enabled && !closed && lastProviderCall < started && ![...files.values()].some((f) => f.box)) {
      off()
      configure(false)
    }
  }, 2400)
}
function configure(verify = true) {
  if (!ws.getConfiguration('lineNote').get('enableComments', true)) {
    off()
    return
  }
  if (enabled) return
  if (!ws.workspaceFolders?.length) return
  controller = v.comments.createCommentController('line-note', 'Line Note')
  try {
    void controller.activeCommentThread
  } catch {
    controller.dispose()
    controller = undefined
    void win.showWarningMessage(
      'Line Note 需要启用实验接口。请完全退出并重新打开 VS Code，使安装时的启动配置生效。',
    )
    return
  }
  enabled = true
  controller.options = { placeHolder: '写 Markdown 笔记…' }
  controller.commentingRangeProvider = {
    async provideCommentingRanges(d) {
      if (!source(d)) return
      lastProviderCall = Date.now()
      try {
        if (await ensure(d)) return [new v.Range(0, 0, d.lineCount - 1, 0)]
      } catch (e) {
        report(e)
      }
    },
  }
  refresh()
  if (verify && v.env.remoteName) {
    clearTimeout(checkTimer)
    checkTimer = setTimeout(verifyProvider, 3500)
  }
}
async function run(arg?: LineArg, recover = false) {
  const ed = arg?.uri ? findEditor(arg.uri) : win.activeTextEditor
  if (!enabled || !ed || !source(ed.document)) return
  const f = await ensure(ed.document)
  if (!f) return
  const selection = selected(ed.selection)
  let location =
    arg?.lineNumber !== undefined &&
    (arg.lineNumber < (selection.startLine ?? selection.line) || arg.lineNumber > selection.line)
      ? { line: arg.lineNumber }
      : selection
  const line = location.line
  if (recover) {
    if (arg?.lineNumber && confirmedAt(f, line)) throw Error('该行已有笔记')
    const notes = detached(f)
    if (!notes.length) {
      void win.showInformationMessage('当前文件没有未定位的笔记。')
      return
    }
    const result = await win.showQuickPick(
      notes.map((n) => ({
        label: '原 ' + label(n) + '  ' + n.description.split('\n')[0],
        detail: n.anchor,
        n,
      })),
      {
        title: arg?.lineNumber ? '重新定位到第 ' + line + ' 行' : '选择要重新定位的笔记',
        matchOnDetail: true,
      },
    )
    if (!result) return
    if (!arg?.lineNumber) {
      const value = await win.showInputBox({
        title: '重新定位 · ' + result.label,
        value: label(location).slice(1),
        prompt: '输入当前文件的行号或范围，例如 18 或 48-62',
        validateInput(value) {
          try {
            const target = parseLines(value)
            if (target.line > f.doc.lineCount) return '行号超出当前文件范围'
            if (confirmedAt(f, target.line)) return '结束行已有笔记'
          } catch (e) {
            return (e as Error).message
          }
        },
      })
      if (!value) return
      location = parseLines(value)
    }
    if (
      !result.n.detached ||
      !f.store.notes.includes(result.n) ||
      f.doc.isClosed ||
      ed.document !== f.doc
    )
      return
    move(allNotes(f), result.n, f.doc, location.line, location.startLine)
    f.store.changed()
    markers(f)
    updateContext()
    void f.store.flush()
    if (f.box?.note === result.n) {
      syncLocation(f)
      return
    }
    ed.revealRange(
      f.doc.lineAt(location.line - 1).range,
      v.TextEditorRevealType.InCenterIfOutsideViewport,
    )
  }
  toggleLine(f, ed, location)
}
export function activate(context: v.ExtensionContext) {
  ctx = context
  closed = false
  recovery = win.createStatusBarItem('lineNote.relocate', v.StatusBarAlignment.Right, 80)
  recovery.name = 'Line Note · 待确认'
  recovery.command = 'lineNote.relocate'
  recovery.tooltip = '带问号的笔记仍可打开。点击选择笔记并指定新行号。'
  ctx.subscriptions.push(recovery)
  highlight = win.createTextEditorDecorationType({
    isWholeLine: true,
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
    dark: { backgroundColor: 'rgba(208,179,107,0.10)' },
    light: { backgroundColor: 'rgba(190,142,32,0.12)' },
  })
  ranges = win.createTextEditorDecorationType({
    isWholeLine: true,
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
  })
  ctx.subscriptions.push(highlight, ranges, gutter)
  // Keep focus detection and typing local to the UI host, even over SSH.
  const timer = setInterval(() => {
    if (enabled && win.visibleTextEditors.length) handleThread()
  }, 18)
  ctx.subscriptions.push(
    { dispose: () => clearInterval(timer) },
    ws.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('lineNote.enableComments')) configure()
      if (e.affectsConfiguration('lineNote.outlineExpanded')) broadcastOutline()
      if (
        enabled &&
        ['editor.folding', 'editor.showFoldingControls', 'editor.glyphMargin', 'comments.visible'].some(
          (name) => e.affectsConfiguration(name),
        )
      )
        for (const f of files.values()) gutter.paint(f.doc, allNotes(f))
    }),
    ws.onDidChangeWorkspaceFolders(() => configure()),
    win.onDidChangeVisibleTextEditors(refresh),
    win.tabGroups.onDidChangeTabs((e) => {
      if (e.closed.length)
        for (const f of files.values()) if (f.paused && !hasTab(f)) f.paused = undefined
    }),
    win.onDidChangeTextEditorSelection((e) => {
      if (e.kind !== v.TextEditorSelectionChangeKind.Mouse) return
      const box = files.get(key(e.textEditor.document))?.box
      if (box && !box.native && e.textEditor === box.view.editor) sourceClicked(box)
    }),
    win.onDidChangeActiveTextEditor((ed) => {
      updateContext()
      if (ed && source(ed.document)) lastEditor = ed
      if (ownInput(ed?.document)) setImmediate(handleThread)
    }),
    win.onDidChangeWindowState((s) => {
      if (s.focused) for (const f of files.values()) if (f.store.dirty) void f.store.flush()
    }),
    ws.onDidOpenTextDocument(beforeComment),
    win.onDidChangeTextEditorVisibleRanges((e) => keepPosition(e.textEditor)),
    ws.onDidChangeTextDocument(onText),
    ws.onDidSaveTextDocument((doc) => {
      const f = files.get(key(doc))
      if (f && f.doc === doc && detached(f).length && track(f.store.notes, doc)) {
        f.anchorDirty = true
        markers(f)
        syncLocation(f)
        updateContext()
      }
      if (f?.anchorDirty && f.store.notes.length) {
        f.anchorDirty = false
        f.store.changed()
        void f.store.flush()
      }
    }),
    ws.onDidCloseTextDocument((doc) => {
      const f = files.get(key(doc))
      if (!f || f.doc !== doc) return
      if (f.box) close(f.box)
      void f.store.flush().finally(() => {
        if (f.doc === doc && doc.isClosed) release(f)
      })
    }),
    commands.registerCommand('lineNote.toggle', (arg?: LineArg) => run(arg).catch(report)),
    commands.registerCommand('lineNote.relocate', (arg?: LineArg) => run(arg, true).catch(report)),
    commands.registerCommand('lineNote.retry', () =>
      Promise.all([...files.values()].map((f) => f.store.flush(true))),
    ),
  )
  // The remote extension host registers its own Comments service on connect.
  // Wait until its startup pass has finished before installing the local provider.
  if (v.env.remoteName) {
    const start = setTimeout(() => {
      if (!closed) configure()
    }, 2200)
    ctx.subscriptions.push({ dispose: () => clearTimeout(start) })
  } else configure()
}
export async function deactivate() {
  closed = true
  clearTimeout(refreshTimer)
  clearTimeout(checkTimer)
  off()
  await Promise.all(
    [...files.values()].map(async (f) => {
      await f.store.flush()
      f.store.stop()
    }),
  )
}
