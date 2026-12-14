import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { parse } from 'jsonc-parser'

test('standalone installer updates JSONC once and can roll back', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'line-note-'))
  try {
    const file = join(tmp, 'argv.json')
    const run = (mode: string) =>
      execFileSync(process.execPath, ['dist/runtime.cjs', mode, file], { stdio: 'pipe' })
    for (const data of [
      '{\n// keep this comment\n"enable-proposed-api":["demo.my-vscode-plugin"],\n"other":123,\n}',
      '{}',
      '{ "other":true }',
    ]) {
      writeFileSync(file, data)
      run('enable')
      const after = readFileSync(file, 'utf8')
      assert.ok(parse(after)['enable-proposed-api'].includes('local.line-note'))
      if (data.includes('// keep')) assert.ok(after.includes('// keep'))
      run('enable')
      assert.equal(readFileSync(file, 'utf8'), after)
      run('disable')
      assert.deepEqual(parse(readFileSync(file, 'utf8')), parse(data))
    }
    writeFileSync(file, '{ invalid file')
    assert.throws(() => run('enable'))
    assert.equal(readFileSync(file, 'utf8'), '{ invalid file')
  } finally {
    rmSync(tmp, { recursive: true })
  }
})
