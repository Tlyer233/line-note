export const noteTypes = ['note', 'todo', 'bug', 'hack'] as const
export type NoteType = (typeof noteTypes)[number]
export const colors: Record<NoteType, string> = {
  note: '#ffeb98',
  todo: '#70bcff',
  bug: '#ff7979',
  hack: '#c5a1ff',
}

export function noteType(value?: unknown): NoteType {
  return noteTypes.find((t) => t === value) ?? 'note'
}
export function nextType(type: NoteType): NoteType {
  return noteTypes[(noteTypes.indexOf(type) + 1) % noteTypes.length]
}

// Five compact actions, including the type name, within a single column.
export const minPanelHeight = 90
