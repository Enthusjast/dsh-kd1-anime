import { useEffect, useRef } from 'react'

export function useRequest() {
  const active = useRef<AbortController>()
  const cancel = () => active.current?.abort()
  useEffect(() => cancel, [])
  return {
    cancel,
    begin() {
      cancel()
      active.current = new AbortController()
      return active.current.signal
    },
  }
}

export function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 320)
}
