import { build } from 'esbuild'
import { copyFile, readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
const base = {
  bundle: true,
  minify: true,
  metafile: true,
  legalComments: 'eof',
  target: 'es2022',
  logLevel: 'info',
}
const compiled = await Promise.all([
  build({
    ...base,
    entryPoints: ['src/extension.ts'],
    platform: 'node',
    external: ['vscode'],
    format: 'cjs',
    outfile: 'dist/extension.js',
  }),
  build({
    ...base,
    entryPoints: ['web/editor.ts'],
    platform: 'browser',
    format: 'iife',
    outfile: 'dist/editor.js',
  }),
  build({
    ...base,
    entryPoints: ['scripts/runtime.cjs'],
    mainFields: ['module', 'main'],
    platform: 'node',
    format: 'cjs',
    outfile: 'dist/runtime.cjs',
  }),
])
await copyFile('web/editor.css', 'dist/editor.css')
// VS Code's Chromium supports WOFF2. Bundle only that format, locally.
const mathDir = 'node_modules/katex/dist'
await mkdir('dist/fonts', { recursive: true })
const mathCss = (await readFile(mathDir + '/katex.min.css', 'utf8')).replace(
  /(format\("woff2"\)),url\([^)]+\) format\("woff"\),url\([^)]+\) format\("truetype"\)/g,
  '$1',
)
await writeFile('dist/katex.css', mathCss)
for (const font of await readdir(mathDir + '/fonts'))
  if (font.endsWith('.woff2')) await copyFile(mathDir + '/fonts/' + font, 'dist/fonts/' + font)
const roots = new Set()
for (const result of compiled)
  for (const input of Object.keys(result.metafile.inputs)) {
    const match = input.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)
    if (match) roots.add(match[0])
  }
let notices = ''
for (const dir of [...roots].sort()) {
  const { name, version, license } = JSON.parse(await readFile(dir + '/package.json'))
  const file = (await readdir(dir)).find((f) => /^(licen[cs]e|copying)([-.].*)?$/i.test(f))
  if (!file) console.warn('Missing license file', dir)
  notices +=
    name +
    ' ' +
    version +
    ' (' +
    license +
    ')\n' +
    (file ? await readFile(dir + '/' + file, 'utf8') : '') +
    '\n\n'
}
await writeFile('ThirdPartyNotices.txt', notices.replace(/[ \t\r]+$/gm, '').trimEnd() + '\n')
