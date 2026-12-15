import type { MarkdownIt } from 'markdown-it'

type Tokens = ReturnType<MarkdownIt['parse']>
export type Heading = { row: number; level: number; title: string }

// Use the same block tokens as the preview. Source rows distinguish equal
// titles, and a hash inside a code fence or a display formula is never a heading.
export function headings(tokens: Tokens) {
  const items: Heading[] = []
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'heading_open' || !token.map) continue
    const inline = tokens[i + 1]
    const title = inline.children
      ?.map((child) => (child.type === 'softbreak' || child.type === 'hardbreak' ? ' ' : child.content))
      .join('')
      .trim()
    items.push({ row: token.map[0], level: Number(token.tag.slice(1)), title: title || '无标题' })
  }
  return items
}

export class Outline {
  private items: Heading[] = []
  private selected?: Element
  private container: HTMLElement
  private jump: (row: number) => void

  constructor(container: HTMLElement, jump: (row: number) => void) {
    this.container = container
    this.jump = jump
    container.addEventListener('mousedown', (e) => e.preventDefault())
    container.addEventListener('click', (e) => {
      const item = e.target instanceof Element && e.target.closest('button')
      if (!item) return
      const row = Number(item.dataset.row)
      this.jump(row)
      this.select(row)
    })
  }

  load(tokens: Tokens) {
    const next = headings(tokens)
    if (
      this.container.childElementCount &&
      next.length === this.items.length &&
      next.every(({ row, level, title }, i) => {
        const prev = this.items[i]
        return row === prev.row && level === prev.level && title === prev.title
      })
    )
      return
    this.selected = undefined
    this.items = next
    const elements = next.map(({ row, level, title }) => {
      const item = document.createElement('button')
      item.dataset.row = String(row)
      item.dataset.level = String(level)
      item.style.setProperty('--depth', String(level - 1))
      item.title = 'H' + level + ' · ' + title
      item.setAttribute('aria-label', level + ' 级标题，' + title)
      item.textContent = title
      return item
    })
    if (elements.length) this.container.replaceChildren(...elements)
    else {
      const hint = document.createElement('div')
      hint.textContent = '用「# 标题」添加章节'
      this.container.replaceChildren(hint)
    }
  }

  select(row: number) {
    if (this.container.hidden || !this.items.length) return
    const i = this.items.findLastIndex((h) => h.row <= row)
    const item = this.container.children[i] as HTMLElement | undefined
    if (item === this.selected) return
    this.selected?.removeAttribute('aria-current')
    this.selected = item
    if (!item) return
    item.setAttribute('aria-current', 'location')
    // Don't scroll the outer editor or steal focus from the Markdown input.
    const nav = this.container
    if (item.offsetTop < nav.scrollTop) nav.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > nav.scrollTop + nav.clientHeight)
      nav.scrollTop = item.offsetTop + item.offsetHeight - nav.clientHeight
  }
}
