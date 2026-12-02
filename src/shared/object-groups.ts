import type { ObjectInfo } from './types'

export function objectGroupKey(item: ObjectInfo): string {
  if (item.isDirectory) return 'directories'
  const date = new Date(item.lastModified || '')
  const day = date.setHours(0, 0, 0, 0)
  return Number.isNaN(day) ? 'without-date' : String(day)
}

export function countObjectGroups(items: ObjectInfo[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) {
    const key = objectGroupKey(item)
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}
