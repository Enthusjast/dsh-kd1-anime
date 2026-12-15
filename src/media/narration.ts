import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { root } from '../config.js'
import { Failure, invalid } from '../contracts.js'
import { bounded } from '../results/media.js'
import { command, isolationPlatform, launcherEnv } from '../runtime/capability.js'
import { invalidMedia, validateReport } from '../scenes/protocol.js'

const videoLimit = 32 * 1024 * 1024
const unavailable = () => new Failure('narration_unavailable', '没有可用的本地语音。请安装对应语言的 Windows 桌面语音或 Linux libespeak-ng 和语音数据。原片未改动。')
type Cue = { start: number; end: number; text: string }

// Only the installed Microsoft desktop SAPI voices. No interpolated command,
// profile, voice URL, file input, SSML, playback device or third-party provider.
const sapi = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Id -match '^TTS_MS_' })
if (!$voices.Count) { exit 1 }
$inputStream = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$lines = ConvertFrom-Json -InputObject $inputStream.ReadToEnd()
$writer = [IO.BinaryWriter]::new([Console]::OpenStandardOutput())
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(22050, 16, 1)
$remaining = 20 * 22050 * 2
foreach ($line in $lines) {
  $voice = $voices | Where-Object { $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $line.language } | Select-Object -First 1
  if (!$voice) { exit 1 }
  $speaker.SelectVoice($voice.VoiceInfo.Name)
  $pcm = [IO.MemoryStream]::new()
  $speaker.SetOutputToAudioStream($pcm, $format)
  $speaker.Speak([string]$line.text)
  $speaker.SetOutputToNull()
  $remaining -= $pcm.Length
  if ($remaining -lt 0) { exit 3 }
  if (!$pcm.Length) { exit 1 }
  $writer.Write([int]$pcm.Length)
  $writer.Write($pcm.GetBuffer(), 0, [int]$pcm.Length)
  $pcm.Dispose()
}
$writer.Flush()
$speaker.Dispose()`

function run(argv: string[], cwd: string, env: NodeJS.ProcessEnv, input: string, signal: AbortSignal, speech: boolean) {
  signal.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>()
  const proc = execFile(argv[0]!, argv.slice(1), {
    env, cwd, windowsHide: true, encoding: 'buffer', maxBuffer: speech ? 2 * 1024 * 1024 : 4096, killSignal: 'SIGKILL',
  }, (error, stdout) => {
    signal.removeEventListener('abort', stop)
    if (signal.aborted) reject(signal.reason)
    else if (!error) resolve(stdout)
    else if (speech && error.code === 3) reject(new Failure('narration_too_long', '旁白超过短片时长，请缩短文字或延长动画停留。原片未改动。'))
    else if (speech) reject(unavailable())
    else reject(new Failure('worker_failed', '无法在隔离环境中处理旁白，请检查专用 Python 环境和隔离支持。'))
  })
  const stop = () => { proc.kill('SIGKILL') }
  signal.addEventListener('abort', stop, { once: true })
  proc.stdin!.on('error', stop).end(input)
  return promise
}

async function synthesize(lines: { text: string; language: string }[], signal: AbortSignal) {
  const input = JSON.stringify(lines)
  const control = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  if (!isolationPlatform()) throw unavailable()
  if (process.platform === 'win32') {
    const { SystemRoot } = process.env
    if (!SystemRoot || !isAbsolute(SystemRoot)) throw unavailable()
    const system = join(SystemRoot, 'System32')
    const powershell = join(system, 'WindowsPowerShell', 'v1.0')
    const argv = [join(powershell, 'powershell.exe'), '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', sapi]
    return run(argv, system, { SystemRoot, PATH: system, PSModulePath: join(powershell, 'Modules') }, input, control, true)
  }
  const script = join(root, 'python/src/dsh_kd1_anime/narration.py')
  return run(['/usr/bin/python3', '-I', '-B', '-S', script], '/', { LC_ALL: 'C.UTF-8' }, input, control, true)
}

export async function narrationAvailable(signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    await synthesize([], signal)
    return true
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Failure || error instanceof DOMException && error.name === 'TimeoutError') return false
    throw error
  }
}

function prepare(cues: readonly Cue[]) {
  if (!Array.isArray(cues) || !cues.length || cues.length > 32) invalid('旁白需要 1 至 32 段字幕。')
  const lines = []
  const intervals = []
  let total = 0
  let previous = 0
  for (const cue of cues) {
    if (!cue || typeof cue.text !== 'string' || cue.text.length > 256 || (total += cue.text.length) > 1024 ||
        !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < previous || cue.start >= cue.end || cue.end > 20) {
      invalid('旁白时间须在片内依次排列且不重叠，每段最多 256 字，合计最多 1024 字。')
    }
    const text = cue.text.replace(/[\r\n\t]+/g, ' ').trim()
    if (!/[\p{L}\p{N}]/u.test(text) || /[\p{C}<>]|\[\[|\]\]/u.test(text)) invalid('旁白只接受普通文字，不支持语音标记或控制字符。')
    lines.push({ text, language: /\p{Script=Han}/u.test(text) ? 'zh' : 'en' })
    intervals.push({ start: cue.start, end: cue.end })
    previous = cue.end
  }
  return { lines, intervals }
}

async function worker(python: string, box: string, action: 'narrate' | 'verify', signal: AbortSignal, intervals?: Omit<Cue, 'text'>[]) {
  const { argv, cleanup } = await command(python, action, box)
  try {
    const reply = await run(argv, box, launcherEnv(), JSON.stringify({ action, intervals }), signal, false)
    if (reply.toString() !== 'ready') invalidMedia()
  } catch (error) {
    await cleanup?.()
    throw error
  }
  signal.throwIfAborted()
  return JSON.parse((await bounded(join(box, 'out/report.json'), 64 * 1024)).toString())
}

// The caller authorizes execution and supplies only hash-checked movie bytes
// and the corresponding stored timeline, never a workspace path or program.
export async function narrate(python: string, video: Buffer, cues: readonly Cue[], signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  if (!Buffer.isBuffer(video) || !video.length || video.length > videoLimit) invalidMedia()
  const { lines, intervals } = prepare(cues)
  if (!isAbsolute(python) || !isolationPlatform()) throw unavailable()
  const control = AbortSignal.any([signal, AbortSignal.timeout(120000)])
  const box = await mkdtemp(join(await realpath(tmpdir()), 'kd1-narration-'))
  const options = { flag: 'wx', mode: 0o600, signal: control }
  try {
    const speech = await synthesize(lines, control)
    await writeFile(join(box, 'speech.pcm'), speech, options)
    await writeFile(join(box, 'input.mp4'), video, options)
    const result = await worker(python, box, 'narrate', control, intervals)
    if (result.error === 'invalid_arguments') invalid('旁白时段超出原片，请检查字幕时间。')
    if (result.error === 'narration_unavailable') throw unavailable()
    if (result.error === 'narration_too_long') {
      const cue = intervals[result.cue]
      if (!cue || !Number.isInteger(result.samples) || result.samples <= 0) invalidMedia()
      throw new Failure('narration_too_long', `第 ${result.cue + 1} 段旁白需要 ${(result.samples / 48000).toFixed(3)} 秒，只有 ${(cue.end - cue.start).toFixed(3)} 秒。请缩短文字或延长停留，原片未改动。`)
    }
    if (!Number.isFinite(result.duration)) invalidMedia()
    const bytes = await bounded(join(box, 'out/video.mp4'), videoLimit)
    const verify = await mkdtemp(join(box, 'verify-'))
    await writeFile(join(verify, 'input.mp4'), bytes, options)
    const report = validateReport(await worker(python, verify, 'verify', control), { action: 'verify' })
    if (report.diagnostics.length || report.audio !== true || report.duration !== result.duration ||
        report.width !== result.width || report.height !== result.height || report.fps !== 30) invalidMedia()
    control.throwIfAborted()
    return bytes
  } catch (error) {
    signal.throwIfAborted()
    if (control.aborted || error instanceof DOMException && error.name === 'TimeoutError') throw new Failure('timeout', '本地旁白生成超时，原片未改动。')
    if (error instanceof SyntaxError) invalidMedia()
    throw error
  } finally {
    await rm(box, { recursive: true, force: true, maxRetries: 3 })
  }
}
