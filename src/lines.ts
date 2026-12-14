// One-based and inclusive on disk. 'line' is always the gutter/ending row,
// so v0.3 notes and one-line edits keep their existing representation.
export type Span = { line: number; startLine?: number }
export function span(start: number, end: number): Span {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1)
    throw Error('请输入正整数行号')
  if (start > end) throw Error('起始行不能大于结束行')
  return start === end ? { line: end } : { startLine: start, line: end }
}
export function parseLines(input: string): Span {
  const m = /^\s*L?([1-9]\d*)(?:\s*[-–—~]\s*L?([1-9]\d*))?\s*$/i.exec(input)
  if (!m) throw Error('请输入行号或范围，例如 18 或 48-62')
  return span(Number(m[1]), Number(m[2] ?? m[1]))
}
export function label(n: Span) {
  return n.startLine === undefined ? 'L' + n.line : 'L' + n.startLine + '-' + n.line
}
type Position = { line: number; character: number }
export function selected(range: { start: Position; end: Position }): Span {
  const { start, end } = range
  // Shift-selecting whole lines often stops at column 0 of the next row.
  const exclusive = end.line > start.line && end.character === 0
  return span(start.line + 1, end.line + (exclusive ? 0 : 1))
}
