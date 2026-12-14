// Monaco gives a view zone the width of its longest source line. The actual
// editor group can be much narrower. IntersectionObserver sees the outer
// clipping rectangle, including the offsets of a horizontally scrolled group.
export function fitEditorWidth() {
  const root = document.documentElement
  const body = document.body
  let last = ''
  const probes = Array.from({ length: 3 }, () => {
    const el = document.createElement('i')
    el.setAttribute('aria-hidden', 'true')
    el.style.cssText = 'position:fixed;height:1px;pointer-events:none;opacity:0'
    body.appendChild(el)
    return el
  })
  const measure = new IntersectionObserver(
    ([entry]) => {
      const { left, right, top, bottom } = entry.intersectionRect
      if (!entry.isIntersecting || right <= left || bottom <= top) return
      const x = Math.max(0, Math.ceil(left)),
        end = Math.min(innerWidth, Math.floor(right))
      const width = end - x
      if (width < 4) return
      const y = Math.max(0, Math.floor((top + bottom) / 2))
      const key = [x, width, y].join('/')
      if (last === key) return
      last = key
      body.style.left = x + 'px'
      body.style.width = width + 'px'
      // An ordinary observer doesn't fire on a lateral pan at a constant
      // intersection ratio. Watch the old viewport edges for clipping or growth.
      edges.disconnect()
      const positions = [
        [x + 1, width - 2],
        [x - 2, 1],
        [end + 1, 1],
      ]
      probes.forEach((el, i) => {
        el.style.left = positions[i][0] + 'px'
        el.style.width = positions[i][1] + 'px'
        el.style.top = y + 'px'
        edges.observe(el)
      })
    },
    { threshold: Array.from({ length: 101 }, (_, i) => i / 100) },
  )
  function refresh() {
    measure.disconnect()
    measure.observe(root)
  }
  const edges = new IntersectionObserver(
    (entries) => {
      if (
        entries.some((e) =>
          e.target === probes[0] ? e.intersectionRatio < 0.999 : e.intersectionRatio > 0,
        )
      )
        refresh()
    },
    { threshold: [0, 0.01, 0.999] },
  )
  window.addEventListener('resize', refresh)
  refresh()
}
