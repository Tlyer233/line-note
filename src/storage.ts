import * as v from 'vscode'
import { adopt, mergeNotes } from './merge'
import { randomUUID } from 'node:crypto'
import { hash, names, parse, serialize, type Note } from './model'

const fs = v.workspace.fs
const absent = 'missing'
const fingerprint = (s: string | undefined) => (s === undefined ? absent : hash(s))
const conflict = '同一条笔记有冲突，其他笔记已保存。请选择要保留的冲突版本。'
type Resolution = { disk: string; local: string; use: 'local' | 'disk' }
type Draft = { base: string; baseRaw?: string; raw: string }
type Found = { uri: v.Uri; raw: string | undefined; rows: Note[] }

async function read(uri: v.Uri) {
  try {
    return Buffer.from(await fs.readFile(uri)).toString('utf8')
  } catch (error) {
    if ((error as v.FileSystemError).code === 'FileNotFound') return undefined
    throw error
  }
}

// A plain name is taken by the first source. Its siblings keep their hashed
// name even if the original is deleted. Never merge files with the same name.
async function resolve(dir: v.Uri, file: string): Promise<Found> {
  const [plain, unique] = names(file).map((s) => v.Uri.joinPath(dir, s))
  const [a, b] = await Promise.all([read(plain), read(unique)])
  if (b !== undefined) {
    const rows = parse(b)
    if (rows.length && rows[0].file !== file) throw Error('同名笔记文件冲突')
    return { uri: unique, raw: b, rows }
  }
  if (a !== undefined) {
    const rows = parse(a)
    if (rows.length && rows[0].file !== file) return { uri: unique, raw: undefined, rows: [] }
    return { uri: plain, raw: a, rows }
  }
  return { uri: plain, raw: undefined, rows: [] }
}

let writes: Promise<void> = Promise.resolve()
export class Store {
  readonly dir: v.Uri
  readonly file: string
  readonly key: string
  notes: Note[] = []
  private base = absent
  private baseRaw?: string
  private pending?: string
  private timer?: NodeJS.Timeout
  private failed = ''
  private conflicts?: Set<string>
  onRebase?: (changed: Set<string>) => void
  private memento: v.Memento
  onStatus?: (message: string) => void

  constructor(state: v.Memento, folder: v.WorkspaceFolder, doc: v.TextDocument) {
    this.memento = state
    this.dir = v.Uri.joinPath(folder.uri, '.line-note')
    this.file = doc.uri.path.slice(folder.uri.path.replace(/\/$/, '').length + 1)
    this.key = 'draft.' + hash(doc.uri.toString())
  }
  async load() {
    const disk = await resolve(this.dir, this.file)
    this.base = fingerprint(disk.raw)
    this.baseRaw = disk.raw
    this.notes = disk.rows
    const draft = this.memento.get<Draft>(this.key)
    if (!draft) return
    if (draft.raw === disk.raw || (draft.raw === serialize([]) && disk.raw === undefined)) {
      await this.memento.update(this.key, undefined)
      return
    }
    this.baseRaw = draft.base === this.base ? disk.raw : draft.baseRaw
    this.base = draft.base
    const recovered = parse(draft.raw)
    if (recovered.some((n) => n.file !== this.file)) throw Error('草稿的源文件路径无效')
    this.notes = recovered
    this.pending = draft.raw
    this.defer()
  }
  get dirty() {
    return this.pending !== undefined
  }
  statusFor(id: string, status?: string) {
    const current = status ?? (this.failed ? 'failed' : undefined)
    if (current === 'failed' && this.conflicts && !this.conflicts.has(id)) return 'saved'
    return current
  }
  private remember() {
    const draft: Draft | undefined =
      this.pending !== undefined
        ? { base: this.base, baseRaw: this.baseRaw, raw: this.pending }
        : undefined
    return Promise.resolve(this.memento.update(this.key, draft)).catch((e) =>
      console.error('Line Note: 草稿缓存失败', e),
    )
  }
  changed() {
    this.pending = serialize(this.notes)
    void this.remember()
    this.onStatus?.('saving')
    this.defer()
  }
  private defer(delay = 500) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), delay)
  }
  private adopt(rows: Note[]) {
    const incoming = new Map(rows.map((n) => [n.id, n]))
    const changed = new Set<string>()
    for (const note of this.notes) {
      const next = incoming.get(note.id)
      if (
        !next ||
        next.description !== note.description ||
        next.type !== note.type ||
        next.line !== note.line ||
        next.startLine !== note.startLine ||
        next.fallbackLine !== note.fallbackLine ||
        next.detached !== note.detached
      )
        changed.add(note.id)
    }
    this.notes = adopt(this.notes, rows)
    this.onRebase?.(changed)
  }

  // A second window or a script can change the file after our last save.
  // Keep the common version with the draft, even across SSH disconnects.
  private reconcile(disk: Found, choice?: Resolution) {
    const local = this.pending!
    const version = fingerprint(disk.raw)
    if (this.base === version || local === disk.raw) return { raw: local, conflict: false }
    const base =
      this.base === absent
        ? []
        : this.baseRaw !== undefined && hash(this.baseRaw) === this.base
          ? parse(this.baseRaw)
          : undefined
    const { working, writable, conflicts } = mergeNotes(base, parse(local), disk.rows)
    const use = choice?.disk === version && choice.local === local ? choice.use : undefined
    const unresolved = conflicts.length > 0 && !use
    this.adopt(use === 'disk' ? writable : working)
    this.pending = serialize(this.notes)
    if (!unresolved) return { raw: this.pending, conflict: false }
    // Advance the ancestor for successful rows only. Otherwise editing an
    // already-saved new row a second time would create a spurious conflict.
    const ids = new Set(conflicts)
    const partial =
      base || (disk.rows.length && working.length)
        ? serialize([
            ...writable.filter((n) => !ids.has(n.id)),
            ...(base ?? []).filter((n) => ids.has(n.id)),
          ])
        : undefined
    return { raw: serialize(writable), conflict: true, partial, ids }
  }

  async flush(manual = false, choice?: Resolution): Promise<void> {
    clearTimeout(this.timer)
    if (!this.dirty) return
    // Serialize the entire read/merge/write, including rechecking the target
    // before renaming. Queued jobs always use the latest draft.
    const job = writes.then(() => this.save(manual, choice))
    writes = job.catch(console.error)
    await job
  }

  private async save(manual: boolean, choice?: Resolution) {
    if (!this.dirty) return
    let conflictVersion: string | undefined
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const disk = await resolve(this.dir, this.file)
        const result = this.reconcile(disk, choice)
        const raw = result.raw === serialize([]) ? undefined : result.raw
        const pending = this.pending
        if (raw !== disk.raw) {
          if (raw === undefined) {
            if ((await read(disk.uri)) !== disk.raw) continue
            await fs.delete(disk.uri)
          } else {
            await fs.createDirectory(this.dir)
            const temp = v.Uri.joinPath(this.dir, '.' + randomUUID() + '.tmp')
            let renamed = false
            try {
              await fs.writeFile(temp, Buffer.from(raw, 'utf8'))
              if ((await read(disk.uri)) !== disk.raw) continue
              await fs.rename(temp, disk.uri, { overwrite: disk.raw !== undefined })
              renamed = true
            } finally {
              if (!renamed) await Promise.resolve(fs.delete(temp)).catch(() => {})
            }
          }
        }
        if (result.conflict) {
          // Do not advance the common ancestor for unresolved fields. A retry
          // must not turn into permission to overwrite the other version.
          if (result.partial !== undefined) {
            this.baseRaw = result.partial
            this.base = hash(result.partial)
          }
          this.conflicts = result.ids
          conflictVersion = fingerprint(raw)
          await this.remember()
          throw Error(conflict)
        }
        this.baseRaw = raw
        this.base = fingerprint(raw)
        if (this.pending === pending) this.pending = undefined
        this.failed = ''
        this.conflicts = undefined
        await this.remember()
        this.onStatus?.(this.dirty ? 'saving' : 'saved')
        return
      }
      throw Error('笔记文件正被其他程序修改，稍后自动重试。')
    } catch (e) {
      const reason = (e as Error).message
      const warn = manual || reason !== this.failed
      this.failed = reason
      if (!conflictVersion) this.conflicts = undefined
      this.onStatus?.('failed')
      const local = this.pending!
      const disk = conflictVersion
      const actions = disk ? ['查看草稿', '保留本地修改', '保留磁盘修改'] : ['查看草稿', '重试']
      if (warn)
        void v.window
          .showWarningMessage(
            'Line Note · ' + this.file + ' · ' + (disk ? reason : '保存失败，草稿保留在本机。' + reason),
            ...actions,
          )
          .then(async (action) => {
            if (action === '查看草稿')
              await v.window.showTextDocument(
                await v.workspace.openTextDocument({ language: 'json', content: this.pending ?? local }),
              )
            if (action === '重试') await this.flush(true)
            if (disk && (action === '保留本地修改' || action === '保留磁盘修改'))
              await this.flush(true, { disk, local, use: action === '保留本地修改' ? 'local' : 'disk' })
          })
      if (!disk) this.defer(10000)
    }
  }
  stop() {
    clearTimeout(this.timer)
  }
}
