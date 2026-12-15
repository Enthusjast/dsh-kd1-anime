import type { Chapter } from './lesson.js'

// Keep formulas such as T/4, m/s and \sqrt{L/g} intact. Only LF is a text control.
export function unsafeText(text: string) {
  return /(?:(?!\n)\p{Cc}|[\p{Cf}\p{Cs}\p{Zl}\p{Zp}])/u.test(text) ||
    /[a-z]:[\\/]|\\\\|(?:^|[^\p{L}\p{N}_)])\/(?![\s\d])|(?:\.{1,2}|~)[\\/]/iu.test(text) ||
    /[\\/][\p{L}\p{N}_.-]+(?:[\\/]|\.[a-z]\w*\b)/iu.test(text) ||
    /:\/\/|\b(?:https?|file|data|mailto|javascript):|\bwww\.|\[[^[\]\n]*\]\s*[(\[]/iu.test(text)
}

const milliseconds = (seconds: number) => Math.round(seconds * 1000)

export function validateChapters(input: unknown, duration: number): Chapter[] {
  if (!Array.isArray(input) || input.length > 12 || !Number.isFinite(duration) || duration <= 0 || duration > 20) {
    throw new Error('请提供有效片长及最多 12 段章节。')
  }
  const chapters: Chapter[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 3 ||
        !Object.hasOwn(item, 'start') || !Object.hasOwn(item, 'end') || !Object.hasOwn(item, 'text')) {
      throw new Error('每段章节仅接受 start、end 和 text。')
    }
    const { start, end, text } = item
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration ||
        milliseconds(start) >= milliseconds(end)) {
      throw new Error('章节起止时间须在片长范围内，且精确到毫秒后结束时间须晚于开始时间。')
    }
    if (typeof text !== 'string' || !/^.{1,140}$/su.test(text) || !text.trim() || unsafeText(text)) {
      throw new Error('章节须为 1 至 140 字的普通文字，不接受控制字符、路径或链接。')
    }
    chapters.push({ start, end, text: text.trim() })
  }
  chapters.sort((a, b) => a.start - b.start)
  for (let i = 1; i < chapters.length; i++) {
    if (chapters[i]!.start < chapters[i - 1]!.end) throw new Error('章节时间不能重叠。')
  }
  return chapters
}

function timestamp(seconds: number) {
  const ms = milliseconds(seconds)
  return `00:00:${String(Math.floor(ms / 1000)).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
}

export function webVTT(cues: readonly Chapter[]): string {
  let output = 'WEBVTT\n\n'
  for (const { start, end, text } of cues) {
    // An empty line ends a cue; a nonbreaking space preserves a blank line inside it.
    const payload = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/^ *$/gm, '\u00a0')
    output += `${timestamp(start)} --> ${timestamp(end)}\n${payload}\n\n`
  }
  return output
}
