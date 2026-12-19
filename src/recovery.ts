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

export function recoveryIndex(lines: string[], fingerprint: (line: string) => string) {
  const positions = new Map<string, number>()
  const candidates: { line: number; title: boolean; value: string; raw: string }[] = []
  let fence = ''
  for (const [i, source] of lines.entries()) {
    const raw = source.trim()
    if (!raw) continue
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(source)
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) {
      fence = marker[1]
      continue
    }
    if (/^(?: {4}|\t)/.test(source)) continue
    const key = fingerprint(raw)
    // Repeated context (e.g. table separators) cannot prove an offset.
    positions.set(key, positions.has(key) ? 0 : i + 1)
    const title = heading(raw)
    candidates.push({ line: i + 1, title: !!title, raw: title ?? raw, value: plain(title ?? raw) })
  }
  return (anchor: string, context?: string): number | undefined => {
    const title = heading(anchor)
    const original = title ?? anchor
    if (!original || /^(`{3,}|~{3,})/.test(anchor) || !/[\p{L}\p{N}]/u.test(original)) return
    const value = plain(original)
    if (!value) return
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
      if (candidate.title !== !!title || !candidate.value) continue
      const evidence = votes.get(candidate.line)
      const around = evidence && evidence.before > 0 && evidence.after > 0
      let score = 0
      if (candidate.raw === original) score = 1
      else if (candidate.value === value && (value.length >= 4 || title)) score = 0.98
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
          (positions.get(keys[0]) === candidate.line - 1 &&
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
