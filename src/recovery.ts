// Markdown fallback for replacements that destroyed the literal anchor. Keep
// the first four offsets compatible with the original on-disk context field.
export const offsets = [-1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6, -7, 7, -8, 8]

export function heading(s: string) {
  return s
    .match(/^#{1,6}[ \t]+(.+)$/)?.[1]
    .replace(/[ \t]+#+$/, '')
    .trim()
}

function plain(s: string) {
  return s
    .normalize('NFKC')
    .replace(/^(?:[-+*]\s+)?(?:\[[ xX]\]|[☑✅✓✔☐]\uFE0F?)\s*/, '')
    .replace(/[\s*`~，。！？、：；,.!?:;“”"‘’]+/gu, '')
}

// Trigrams work for Chinese text without relying on spaces for tokenization.
function grams(s: string) {
  const set = new Set<string>()
  for (let i = 2; i < s.length; i++) set.add(s.slice(i - 2, i + 1))
  return set
}

function part(s: string, markdown: boolean) {
  if (!markdown) return { kind: 'code', raw: s, value: s.replace(/\s+/g, ' ') }
  const opener = s.match(/^(?:`{3,}|~{3,})(.*)$/)
  const title = heading(s)
  const raw = opener ? opener[1].trim() : (title ?? s)
  return { kind: opener ? 'fence' : title ? 'heading' : 'text', raw, value: plain(raw) }
}

export function recoveryIndex(lines: string[], fingerprint: (line: string) => string, markdown = true) {
  const positions = new Map<string, number>()
  const candidates: (ReturnType<typeof part> & { line: number })[] = []
  let fence = ''
  for (const [i, source] of lines.entries()) {
    const raw = source.trim()
    if (!raw) continue
    // Code inside a Markdown fence can locate the opening caption, but
    // must not itself match ordinary paragraphs or headings.
    const key = fingerprint(raw)
    positions.set(key, positions.has(key) ? 0 : i + 1)
    const marker = markdown ? /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(source) : null
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) fence = marker[1]
    if (markdown && /^(?: {4}|\t)/.test(source)) continue
    candidates.push({ line: i + 1, ...part(raw, markdown) })
  }
  return (anchor: string, context?: string): number | undefined => {
    const { kind, raw: original, value } = part(anchor, markdown)
    if (!value || !/[\p{L}\p{N}]/u.test(original)) return
    const stem = kind === 'fence' ? value.replace(/\([^()]*\)$/, '') : ''
    const votes = new Map<number, { before: number; after: number }>()
    const keys = context?.split('.') ?? []
    for (const [i, offset] of offsets.entries()) {
      const neighbor = positions.get(keys[i])
      if (!neighbor) continue
      const row = neighbor - offset
      const v = votes.get(row) ?? { before: 0, after: 0 }
      if (offset < 0) v.before++
      else v.after++
      votes.set(row, v)
    }
    const sourceGrams = value.length >= 10 && value.length <= 4096 ? grams(value) : undefined
    let best = 0,
      second = 0,
      row = 0
    for (const candidate of candidates) {
      if (candidate.kind !== kind || !candidate.value) continue
      const evidence = votes.get(candidate.line)
      const around = evidence && evidence.before > 0 && evidence.after > 0
      let score = 0
      if (candidate.raw === original) score = 1
      else if (candidate.value === value && (value.length >= 4 || kind === 'heading')) score = 0.98
      else if (stem.length >= 8 && candidate.value.replace(/\([^()]*\)$/, '') === stem) score = 0.94
      else if (
        sourceGrams &&
        candidate.value.length >= value.length * 0.55 &&
        candidate.value.length <= value.length * 1.8
      ) {
        const other = grams(candidate.value)
        let common = 0
        for (const part of other) if (sourceGrams.has(part)) common++
        const similarity = (2 * common) / (sourceGrams.size + other.size)
        if (similarity >= 0.8 || (evidence && similarity >= 0.62)) score = similarity
      }
      // Substitution between two surviving, unique lines. A deletion or
      // insertion shifts one side, so the two votes will no longer agree.
      if (
        around &&
        (evidence.before + evidence.after >= 3 ||
          (markdown &&
            kind !== 'fence' &&
            positions.get(keys[0]) === candidate.line - 1 &&
            positions.get(keys[1]) === candidate.line + 1))
      ) {
        score = Math.max(score, 0.74)
      }
      if (!score) continue
      if (evidence) score += around ? 0.18 : 0.07
      if (score > best) {
        second = best
        best = score
        row = candidate.line
      } else second = Math.max(second, score)
    }
    return row && best - second >= 0.1 ? row : undefined
  }
}
