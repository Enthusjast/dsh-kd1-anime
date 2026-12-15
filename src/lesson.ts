// Shared data only. No paths or authority flow from the browser into the execution layer.
export interface Chapter { start: number; end: number; text: string }
export interface Reference {
  experimentId: string
  revision: number
  instanceId?: string
  inspectionId: string
  batchId: string
  kind: 'frame' | 'video'
  sha256: string
}
export interface Reading {
  at: number
  physicalTime: number
  method: string
  conditions: string
  values: Record<string, { value?: number; unit?: string; reason?: string; error?: string }>
}
export interface Lesson extends Reference {
  callId: string
  sceneClass: string
  sourceHash: string
  createdAt: number
  duration: number
  actualTime?: number
  bytes: number
  audio?: boolean
  poster?: string
  parameters: Record<string, number>
  controls: { name: string; label: string; unit: string; default: number; minimum: number; maximum: number; step: number }[]
  frames: { batchId: string; actualTime: number; sha256: string }[]
  readings: Reading[]
  chapters: Chapter[]
  selection?: { step: string; version: number; question: string; explanation?: string; reasoning?: string; observation: string; limitations: string; reviewedAt: number; reviewedSha256: string }
  selectionPending?: { step: string; version: number }
  layout: string
  diagnostics: string[]
  warning?: string
}
export interface Shelf {
  items: Lesson[]
  callBatches: Record<string, string>
  nextCursor?: string
  jobs: Record<string, string>
  unavailable: Record<string, string>
  workspaceId: string
  canExecute: boolean
  canWrite: boolean
}
export function reference(item: Reference): Reference {
  const { experimentId, revision, instanceId, inspectionId, batchId, kind, sha256 } = item
  return { experimentId, revision, ...(instanceId && { instanceId }), inspectionId, batchId, kind, sha256 }
}
export function sameRef(a: Reference, b: Reference) {
  return a.batchId === b.batchId && a.experimentId === b.experimentId && a.instanceId === b.instanceId &&
    a.revision === b.revision && a.inspectionId === b.inspectionId && a.kind === b.kind && a.sha256 === b.sha256
}
