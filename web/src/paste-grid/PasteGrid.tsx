import { useEffect, useRef } from 'react'
import { mountGrid, type PasteGridProps } from './paste-grid.js'
import './paste-grid.css'

export type { PasteGridIssue, PasteGridProps } from './paste-grid.js'

export function PasteGrid(props: PasteGridProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const instanceRef = useRef<ReturnType<typeof mountGrid> | null>(null)
  const initialPropsRef = useRef(props)

  useEffect(() => {
    if (!hostRef.current) return
    instanceRef.current = mountGrid(hostRef.current, initialPropsRef.current)
    return () => {
      instanceRef.current?.destroy()
      instanceRef.current = null
    }
  }, [])

  useEffect(() => {
    instanceRef.current?.update(props)
  }, [props])

  return <div ref={hostRef} />
}
