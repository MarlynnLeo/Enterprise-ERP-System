export function flattenTree(items = [], parentName = '', visited = new Set()) {
  const result = []
  for (const item of items) {
    const key = item.id ?? item
    if (visited.has(key)) continue
    visited.add(key)
    result.push({ ...item, parentName: item.parentName || parentName })
    result.push(...flattenTree(item.children || [], item.name || '', visited))
  }
  return result
}
