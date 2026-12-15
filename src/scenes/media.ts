import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { Failure } from '../contracts.js'
import { bounded, digest, hasCode } from '../results/media.js'
import { frameTime, invalidMedia, reviewTimes, sheetNames, validateReport, type Moment, type Preset, type Report, type SceneRequest } from './protocol.js'
import type { Artifact } from './store.js'

export type Run = (request: SceneRequest, input: Buffer | ((page: number) => Promise<Buffer>)) => Promise<string>

async function reportFrom(out: string, request?: SceneRequest) {
  try {
    const report = await bounded(join(out, 'report.json'), 65536)
    return validateReport(JSON.parse(report.toString('utf8')), request)
  } catch (error) {
    if (error instanceof SyntaxError || hasCode(error, 'ENOENT', 'invalid_file')) invalidMedia()
    throw error
  }
}

async function save(dir: string, file: string, kind: Artifact['kind'], data: Buffer, width: number, height: number) {
  await writeFile(join(dir, file), data, { flag: 'wx', mode: 0o600 })
  return { file, kind, bytes: data.length, sha256: digest(data), width, height }
}

async function png(dir: string, file: string, kind: Artifact['kind'], bytes: Buffer, expected?: Pick<Report, 'width' | 'height'>) {
  if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') invalidMedia()
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height || width > 4096 || height > 4096 || width * height > 8_388_608 ||
      (expected && (expected.width !== width || expected.height !== height))) invalidMedia()
  try { PNG.sync.read(bytes, { checkCRC: true }) } catch { invalidMedia() }
  return save(dir, file, kind, bytes, width, height)
}

export type Verification = { out: string; facts: Report }

export async function verifyVideo(run: Run, bytes: Buffer, preset: Preset | undefined, duration: number, times?: Moment[]) {
  const request: SceneRequest = { action: 'verify', preset, ...(times && { reviewFrames: reviewTimes(times, duration) }) }
  const out = await run(request, bytes)
  const facts = await reportFrom(out, request)
  const final = preset === 'final'
  if (facts.diagnostics.length || facts.duration !== duration || facts.width !== (final ? 1920 : 1280) ||
      facts.height !== (final ? 1080 : 720)) invalidMedia()
  return { out, facts }
}

export async function collectReview({ out, facts }: Verification, dir: string, slot: number, actualTime: number) {
  try {
    const bytes = await bounded(join(out, `review-${slot}.png`), 16 * 1024 ** 2)
    const artifact = await png(dir, 'frame.png', 'frame', bytes, facts)
    const { width, height, fps, duration } = facts
    const report: Report = { layout: 'unchecked', checkedAt: [], timeline: [], diagnostics: [], width, height, fps, duration, actualTime }
    return { report, artifacts: [artifact] }
  } catch (error) {
    if (!hasCode(error, 'invalid_media', 'invalid_file', 'ENOENT')) throw error
  }
}

async function checkPages(folder: string, files: string[]) {
  const names = await readdir(folder)
  if (names.length !== files.length + 1 || !names.includes('report.json') || files.some(file => !names.includes(file))) invalidMedia()
}

const correctable = ['layout_overlap', 'small_text', 'layout_issue', 'out_of_frame']

// The scene's report is only advisory. Decode untrusted bytes in a new sandbox that cannot import the scene.
export async function collectMedia(run: Run, dir: string, request: SceneRequest, input: Buffer, reviews?: Moment[]):
  Promise<{ report: Report; artifacts: Artifact[]; verification?: Verification }> {
  const out = await run(request, input)
  const report = await reportFrom(out, request)
  if (report.audio !== undefined) invalidMedia() // Only the separate verifier can attest to audio.
  const artifacts: Artifact[] = []
  if (request.action === 'measure') return { report, artifacts }
  if (report.diagnostics.some(d => d.code === 'invalid_media')) invalidMedia()
  if (report.diagnostics.some(d => d.code === 'dependency_missing')) {
    throw new Failure('dependency_missing', '隔离环境缺少依赖，请使用已安装的模块并核对 Python 环境。')
  }
  if (report.diagnostics.some(d => !correctable.includes(d.code))) return { report, artifacts }
  const output = async (file: string, folder = out) => {
    try { return await bounded(join(folder, file), file === 'video.mp4' ? 32 * 1024 ** 2 : 16 * 1024 ** 2) }
    catch (error) {
      if (hasCode(error, 'ENOENT', 'invalid_file')) invalidMedia()
      throw error
    }
  }
  if (report.fps !== 30) invalidMedia()
  if (request.action === 'inspect' || request.action === 'render') {
    const samples = report.sampledAt
    if (!samples?.length || report.layout === 'unchecked' ||
        (report.layout !== 'skipped_3d' && (report.checkedAt.length !== samples.length || report.checkedAt.some((t, i) => t !== samples[i]))) ||
        (report.partial && (!request.times || request.times.includes('end'))) || (!report.partial && !report.duration)) invalidMedia()
    for (const at of request.times ?? []) {
      const time = at === 'end' ? report.duration! - 1 / 30 : at
      if (!samples.some(t => t <= time + 1e-9 && time - t < 1 / 30)) invalidMedia()
    }
  } else {
    if (report.actualTime === undefined || !report.duration || report.actualTime >= report.duration) invalidMedia()
    if (request.at === undefined || report.actualTime !== frameTime(request.at, report.duration)) invalidMedia()
  }
  const final = request.preset === 'final'
  const size = { width: final ? 1920 : 1280, height: final ? 1080 : 720 }
  if (request.action === 'render') {
    const bytes = await output('video.mp4')
    const verification = await verifyVideo(run, bytes, request.preset, report.duration!, reviews)
    const { out: checked, facts } = verification
    Object.assign(report, size, { duration: facts.duration, fps: facts.fps, audio: facts.audio })
    artifacts.push(await save(dir, 'video.mp4', 'video', bytes, size.width, size.height))
    artifacts.push(await png(dir, 'poster.png', 'poster', await bounded(join(checked, 'poster.png'), 16 * 1024 ** 2), facts))
    return { report, artifacts, verification }
  } else if (request.action === 'decode') {
    if (report.width !== size.width || report.height !== size.height) invalidMedia()
    artifacts.push(await png(dir, 'frame.png', 'frame', await output('frame.png'), report))
  } else if (request.action === 'inspect') {
    const sampleCount = report.sampledAt!.length
    const files = sheetNames(sampleCount)
    await checkPages(out, files)
    const checked = await run({ action: 'sheets', sampleCount }, page => output(files[page - 1]!))
    if ((await reportFrom(checked)).diagnostics.length) invalidMedia()
    await checkPages(checked, files)
    for (const [i, file] of files.entries()) {
      const tiles = Math.min(6, sampleCount - 6 * i)
      const width = tiles === 1 ? 960 : 1928
      const height = Math.ceil(tiles / 2) * 576 - 8
      artifacts.push(await png(dir, file, 'storyboard', await output(file, checked), { width, height }))
    }
  } else {
    const checked = await run({ action: 'png' }, await output('frame.png'))
    const facts = await reportFrom(checked)
    if (facts.diagnostics.length || facts.width !== size.width || facts.height !== size.height) invalidMedia()
    artifacts.push(await png(dir, 'frame.png', 'frame', await output('frame.png', checked), facts))
    Object.assign(report, size)
  }
  return { report, artifacts }
}
