import * as v from 'vscode'
import { randomUUID } from 'node:crypto'
import { hash, names, parse, serialize, type Note } from './model'

const fs = v.workspace.fs
const absent = 'missing'
const fingerprint = (s: string | undefined) => (s === undefined ? absent : hash(s))
const conflict = '磁盘上的笔记已更改，未覆盖。可通过「Line Note: 重试保存」查看待保存版本。'
type Draft = { base: string; raw: string }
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
  private pending?: string
  private timer?: NodeJS.Timeout
  private failed = ''
  private saving?: Promise<void>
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
    this.notes = disk.rows
    const draft = this.memento.get<Draft>(this.key)
    if (!draft) return
    if (draft.raw === disk.raw || (draft.raw === serialize([]) && disk.raw === undefined)) {
      await this.memento.update(this.key, undefined)
      return
    }
    this.base = draft.base
    this.notes = parse(draft.raw)
    this.pending = draft.raw
    this.defer()
  }
  get dirty() {
    return this.pending !== undefined
  }
  private remember() {
    const draft: Draft | undefined =
      this.pending !== undefined ? { base: this.base, raw: this.pending } : undefined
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
  async flush(manual = false): Promise<void> {
    clearTimeout(this.timer)
    if (this.saving) {
      await this.saving
      if (!this.dirty || (this.failed && !manual)) return
    }
    if (!this.dirty) return
    const job = writes.then(async () => {
      const raw = this.pending
      if (raw === undefined) return
      try {
        const disk = await resolve(this.dir, this.file)
        const removing = raw === serialize([])
        if ((removing ? undefined : raw) !== disk.raw) {
          if (this.base !== fingerprint(disk.raw)) throw Error(conflict)
          if (removing) await fs.delete(disk.uri)
          else {
            await fs.createDirectory(this.dir)
            const temp = v.Uri.joinPath(this.dir, '.' + randomUUID() + '.tmp')
            try {
              await fs.writeFile(temp, Buffer.from(raw, 'utf8'))
              if ((await read(disk.uri)) !== disk.raw) throw Error(conflict)
              await fs.rename(temp, disk.uri, { overwrite: disk.raw !== undefined })
            } catch (e) {
              try {
                await fs.delete(temp)
              } catch {}
              throw e
            }
          }
        }
        this.base = removing ? absent : hash(raw)
        if (this.pending === raw) this.pending = undefined
        this.failed = ''
        await this.remember()
        this.onStatus?.(this.dirty ? 'saving' : 'saved')
      } catch (e) {
        const reason = (e as Error).message
        const warn = manual || reason !== this.failed
        this.failed = reason
        this.onStatus?.('failed')
        if (warn)
          void v.window
            .showWarningMessage('Line Note 保存失败，草稿保留在本机。' + reason, '查看草稿', '重试')
            .then(async (action) => {
              if (action === '查看草稿')
                await v.window.showTextDocument(
                  await v.workspace.openTextDocument({ language: 'json', content: this.pending ?? raw }),
                )
              if (action === '重试') void this.flush(true)
            })
        if (reason !== conflict) this.defer(10000)
      }
    })
    this.saving = job
    writes = job.catch(console.error)
    await job
    if (this.saving === job) this.saving = undefined
  }
  stop() {
    clearTimeout(this.timer)
  }
}
