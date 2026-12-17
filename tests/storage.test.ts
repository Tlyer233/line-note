import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import type * as vscode from 'vscode'
import { hash, parse, serialize, type Note } from '../src/model.ts'

// Exercise the production Store against an in-memory workspace. Only the VS
// Code transport is replaced, including its local draft cache and atomic rename.
const compiled = buildSync({
  entryPoints: ['src/storage.ts'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
  external: ['vscode'],
}).outputFiles[0].text
const loadStore = new Function('module', 'require', compiled)
const nodeRequire = createRequire(import.meta.url)
const file = 'docs/notes.md'
const row = (id: string, line: number): Note => ({
  id,
  file,
  line,
  anchor: 'heading ' + line,
  description: 'body ' + id,
})
const target = '/work/.line-note/notes.md.json'
function workspace(initial: Note[]) {
  const files = new Map([[target, serialize(initial)]])
  const cache = new Map<string, unknown>()
  const warnings: string[] = []
  const uri = (path: string) => ({ path, toString: () => path })
  const fs = {
    readFile: async ({ path }: vscode.Uri) => {
      const text = files.get(path)
      if (text === undefined) throw Object.assign(Error('missing'), { code: 'FileNotFound' })
      return Buffer.from(text)
    },
    writeFile: async ({ path }: vscode.Uri, content: Buffer) => {
      files.set(path, content.toString())
    },
    createDirectory: async () => {},
    delete: async ({ path }: vscode.Uri) => {
      files.delete(path)
    },
    rename: async (a: vscode.Uri, b: vscode.Uri) => {
      files.set(b.path, files.get(a.path)!)
      files.delete(a.path)
    },
  }
  const api = {
    Uri: { joinPath: (root: vscode.Uri, name: string) => uri(root.path + '/' + name) },
    workspace: { fs },
    window: {
      showWarningMessage: async (message: string) => {
        warnings.push(message)
      },
    },
  }
  const module = { exports: {} as typeof import('../src/storage.ts') }
  loadStore(module, (name: string) => (name === 'vscode' ? api : nodeRequire(name)))
  const memento = {
    keys: () => [...cache.keys()],
    get: (k: string) => cache.get(k),
    update: async (k: string, v: unknown) => {
      if (v === undefined) cache.delete(k)
      else cache.set(k, v)
    },
  }
  const open = () =>
    new module.exports.Store(
      memento as vscode.Memento,
      { uri: uri('/work') } as vscode.WorkspaceFolder,
      { uri: uri('/work/' + file) } as vscode.TextDocument,
    )
  return { files, cache, warnings, open, fs, read: () => parse(files.get(target)!) }
}

test('a legacy stuck draft can reattach two notes, add one and keep saving', async () => {
  const w = workspace([row('a', 2), row('b', 72)].map((n) => ({ ...n, detached: true })))
  const s = w.open()
  const notes = [row('c', 447), row('a', 462), row('b', 463)]
  w.cache.set(s.key, { base: 'previous-version', raw: serialize(notes) })
  await s.load()
  await s.flush()
  assert.deepEqual(w.read(), notes)
  assert.equal(w.cache.size, 0)
  s.notes.push(row('d', 470))
  s.changed()
  await s.flush()
  assert.equal(w.read().length, 4)
  assert.deepEqual(w.warnings, [])
})

test('a concurrent edit between temporary write and rename is merged on retry', async () => {
  const w = workspace([row('a', 2)])
  const s = w.open()
  await s.load()
  const active = s.notes[0]
  Object.assign(active, { line: 6, anchor: 'moved' })
  s.changed()
  const write = w.fs.writeFile
  w.fs.writeFile = async (uri, content) => {
    await write(uri, content)
    w.files.set(target, serialize([{ ...row('a', 2), description: 'external' }]))
  }
  await s.flush()
  assert.deepEqual(w.read(), [{ ...row('a', 6), anchor: 'moved', description: 'external' }])
  assert.equal(active, s.notes[0])
  assert.equal(active.description, 'external')
  assert.equal(w.files.size, 1)
  assert.equal(s.dirty, false)
})

test('conflict survives restart without blocking new notes or subsequent edits', async () => {
  const w = workspace([row('a', 2)])
  const s = w.open()
  await s.load()
  s.notes[0].description = 'mine'
  s.changed()
  w.files.set(target, serialize([{ ...row('a', 2), description: 'theirs' }]))
  await s.flush()
  assert.ok(s.dirty)
  assert.equal(w.read()[0].description, 'theirs')
  const next = w.open()
  await next.load()
  assert.equal(next.notes[0].description, 'mine')
  const n = row('b', 3)
  next.notes.push(n)
  for (const description of ['first', 'second']) {
    n.description = description
    next.changed()
    await next.flush()
    assert.equal(w.read()[1].description, description)
    assert.equal(w.read()[0].description, 'theirs')
    assert.equal(next.statusFor('a'), 'failed')
    assert.equal(next.statusFor('b'), 'saved')
  }
  const choice = w.cache.get(next.key) as { raw: string }
  await next.flush(true, { local: choice.raw, disk: hash(w.files.get(target)!), use: 'local' })
  assert.equal(w.read()[0].description, 'mine')
  assert.equal(w.read()[1].description, 'second')
  assert.ok(!next.dirty)
  assert.equal(w.cache.size, 0)
})

test('removing the last note does not delete a different note added by another writer', async () => {
  const w = workspace([row('a', 2)])
  const s = w.open()
  await s.load()
  s.notes = []
  s.changed()
  w.files.set(target, serialize([row('a', 2), row('b', 7)]))
  await s.flush()
  assert.deepEqual(w.read(), [row('b', 7)])
  assert.equal(s.dirty, false)
})
