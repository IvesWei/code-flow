import {
  codeSnapshotContainsExcerpt,
  codeSnapshotContainsPath,
  normalizeCodeSnapshotText,
} from '../requirements/code-snapshot.js'
import type { CodebaseHandle } from './types.js'

export interface VerifiableSnapshot {
  sourceId: string
  text: string
  handle?: CodebaseHandle
}

export function snapshotHasPath(snapshot: VerifiableSnapshot, path: string): boolean {
  if (snapshot.handle) return snapshot.handle.hasPath(path)
  return codeSnapshotContainsPath(snapshot.text, path)
}

export function snapshotContainsExcerpt(snapshot: VerifiableSnapshot, path: string, quote: string): boolean {
  if (snapshot.handle) return snapshot.handle.containsExcerpt(path, quote)
  return codeSnapshotContainsExcerpt(snapshot.text, path, quote)
}

export function snapshotContainsText(snapshot: VerifiableSnapshot, literal: string): boolean {
  if (!literal) return false
  if (snapshot.handle) return snapshot.handle.containsText(literal)
  return snapshot.text.includes(literal) || normalizeCodeSnapshotText(snapshot.text).includes(normalizeCodeSnapshotText(literal))
}

export function snapshotFileContent(snapshot: VerifiableSnapshot, path: string): string | undefined {
  if (snapshot.handle) return snapshot.handle.readFileSync(path)
  const marker = `Path: ${JSON.stringify(path)}`
  const start = snapshot.text.indexOf(marker)
  if (start < 0) return undefined
  const next = snapshot.text.indexOf('\nPath: ', start + marker.length)
  return snapshot.text.slice(start, next < 0 ? undefined : next)
}
