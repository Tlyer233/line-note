// Only change the requested extension's entry. Keep comments and other flags.
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
const { parse, modify, applyEdits } = require('jsonc-parser')
const mode = process.argv[2],
  id = 'local.line-note',
  key = 'enable-proposed-api'
if (!['enable', 'disable', 'check'].includes(mode)) throw Error('Expected enable, disable or check')
const argv = process.argv[3] || path.join(os.homedir(), '.vscode', 'argv.json')
const errors = [],
  content = fs.existsSync(argv) ? fs.readFileSync(argv, 'utf8') : '{}\n'
const obj = parse(content, errors, { allowTrailingComma: true })
if (
  errors.length ||
  !obj ||
  Array.isArray(obj) ||
  typeof obj !== 'object' ||
  (key in obj && !Array.isArray(obj[key]))
)
  throw Error('无法安全解析 ' + argv)
const current = obj[key] ?? [],
  has = current.includes(id)
if (mode === 'check') {
  console.log(has ? 'enabled' : 'inactive')
  process.exit(0)
}
if (has === (mode === 'enable')) process.exit(0)
const next = mode === 'enable' ? [...current, id] : current.filter((s) => s !== id)
const opts = { formattingOptions: { insertSpaces: false, tabSize: 4, eol: '\n' } }
const edits = modify(content, [key], next.length ? next : undefined, opts)
const changed = applyEdits(content, edits)
const result = parse(changed, errors, { allowTrailingComma: true })
const before = { ...obj },
  after = { ...result }
delete before[key]
delete after[key]
if (
  errors.length ||
  JSON.stringify(before) !== JSON.stringify(after) ||
  JSON.stringify(result[key] || []) !== JSON.stringify(next)
)
  throw Error('启动配置校验失败')
fs.mkdirSync(path.dirname(argv), { recursive: true })
const backup = path.join(path.dirname(argv), 'line-note-backups')
fs.mkdirSync(backup, { mode: 0o700, recursive: true })
const tmp = argv + '.line-note-' + process.pid
if (fs.existsSync(argv)) {
  if (fs.lstatSync(argv).isSymbolicLink()) throw Error('请指定 argv.json 实际路径')
  fs.copyFileSync(argv, path.join(backup, 'argv.' + Date.now() + '.json'))
}
fs.writeFileSync(tmp, changed, { mode: 0o600, flag: 'wx' })
fs.renameSync(tmp, argv)
console.log('Line Note ' + mode + ' · ' + argv)
