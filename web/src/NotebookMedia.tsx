import { useRef, useState, type PointerEvent } from 'react'
import type { DrawingStroke, ImageBlock } from './domain/types'
import './NotebookMedia.css'

const pens = ['#1246dc','#d45038','#108463','#182334']
type InkProps = {
  strokes: DrawingStroke[]
  onChange?: (strokes: DrawingStroke[]) => void
  height?: number
  overlay?: boolean
}

export function DrawingSurface({ strokes, onChange, height = 220, overlay = false }: InkProps) {
  const [ink, setInk] = useState(pens[0])
  const [erase, setErase] = useState(false)
  const [draft, setDraft] = useState<DrawingStroke>()
  const [history, setHistory] = useState<DrawingStroke[][]>([])
  const active = useRef<DrawingStroke | null>(null)
  const change = (next: DrawingStroke[]) => {
    setHistory(items => [...items.slice(-24), strokes])
    onChange?.(next)
  }
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: 720 * (e.clientX-rect.left)/rect.width, y: height * (e.clientY-rect.top)/rect.height }
  }
  const eraser = (e: PointerEvent<SVGSVGElement>) => {
    const pos = point(e)
    const next = strokes.filter(s => !s.points.some(p=>Math.hypot(p.x-pos.x,p.y-pos.y)<12))
    if (next.length !== strokes.length) change(next)
  }
  return <div data-testid="drawing-surface" className={'page-drawing'+(overlay?' ink-overlay':'')+(onChange?' is-live':'')}>
    {onChange && <div className="page-ink-tools">
      {pens.map(color=><button key={color} type="button" className="ink-swatch" title={['Blue','Coral','Green','Black'][pens.indexOf(color)]+' pen'}
        aria-label={['Blue','Coral','Green','Black'][pens.indexOf(color)]+' pen'} aria-pressed={ink===color && !erase}
        style={{backgroundColor:color}} onClick={()=>{ setInk(color); setErase(false) }}/>)}
      <button type="button" aria-pressed={erase} onClick={()=>setErase(!erase)}>Eraser</button>
      <button type="button" disabled={!history.length} onClick={()=>{onChange(history[history.length-1]);setHistory(history.slice(0,-1))}}>Undo ink</button>
      <button type="button" disabled={!strokes.length} onClick={()=>change([])}>Clear</button>
    </div>}
    <svg role="img" aria-label="Freehand notebook drawing" viewBox={'0 0 720 '+height} preserveAspectRatio="none"
      onPointerDown={e=>{
        if(!onChange || e.button!==0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        if(erase) return eraser(e)
        const start=point(e)
        active.current={id:crypto.randomUUID(),width:2.5,color:ink,points:[start,start]}
        setDraft(active.current)
      }}
      onPointerMove={e=>{
        if (!onChange || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        if(erase) return eraser(e)
        if(!active.current) return
        active.current={...active.current,points:[...active.current.points,point(e)]}
        setDraft(active.current)
      }}
      onPointerUp={()=>{
        if(active.current) change([...strokes,active.current])
        active.current=null
        setDraft(undefined)
      }}
      onPointerCancel={()=>{active.current=null;setDraft(undefined)}}>
      {(draft?[...strokes,draft]:strokes).map(s=><polyline key={s.id} points={s.points.map(p=>p.x+','+p.y).join(' ')} fill="none" stroke={s.color} strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round"/>)}
    </svg>
  </div>
}

type MediaProps = {
  block: ImageBlock
  src?: string
  title: string
  onChange?: (next: ImageBlock) => void
  onMove?: (direction: -1|1) => void
  onPreview?: () => void
}
export function NotebookImage({block, src, title, onChange, onMove, onPreview}: MediaProps) {
  const [annotate,setAnnotate]=useState(false)
  const [previewWidth,setPreviewWidth]=useState<number>()
  const drag=useRef<{start:number;width:number}|null>(null)
  const width=previewWidth ?? block.width ?? 560
  const opacity=Math.round(100*(block.opacity ?? 1))
  const clamp=(n:number)=>Math.max(160,Math.min(1100,Math.round(n)))
  return <figure className={'page-figure'+(onChange?' is-editable':'')} data-testid="image-block-card">
    {onChange && <div className="figure-tools">
      <button type="button" title="Move up one block" aria-label="Move image up" onClick={()=>onMove?.(-1)}>↑</button>
      <button type="button" title="Move down one block" aria-label="Move image down" onClick={()=>onMove?.(1)}>↓</button>
      <select aria-label="Image alignment" value={block.align || 'left'} onChange={e=>onChange({...block,align:e.target.value as ImageBlock['align']})}>
        <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
      </select>
      <label>Width<input aria-label="Image width" type="range" min="160" max="1100" value={width} onChange={e=>onChange({...block,width:Number(e.target.value)})}/></label>
      <label>Opacity<input aria-label="Image opacity" type="range" min="10" max="100" value={opacity} onChange={e=>onChange({...block,opacity:Number(e.target.value)/100})}/><output>{opacity}%</output></label>
      <button type="button" aria-pressed={annotate} onClick={()=>setAnnotate(!annotate)}>Draw on image</button>
    </div>}
    <div className="figure-placement" style={{width, marginInline:block.align==='right'?'auto 0':block.align==='center'?'auto':'0 auto'}}>
      <div className="figure-photo" data-testid="image-block-preview">
        {src ? <img src={src} alt={title} draggable="false" style={{opacity:opacity/100}}/>:<div className="media-placeholder">Image unavailable</div>}
        {src && ((block.strokes?.length||0)>0 || annotate) && <DrawingSurface overlay strokes={block.strokes||[]} height={300}
          onChange={onChange && annotate ? strokes=>onChange({...block,strokes}):undefined}/>}
        {src && onPreview && <button className="figure-open" type="button" aria-label={'Enlarge '+title} onClick={onPreview}>View image</button>}
        {src && onChange && <button type="button" className="figure-size" aria-label="Resize image" title="Drag to resize. Use arrow keys for fine adjustments."
          onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={start:e.clientX,width:e.currentTarget.parentElement!.clientWidth}}}
          onPointerMove={e=>{if(drag.current)setPreviewWidth(clamp(drag.current.width+e.clientX-drag.current.start))}}
          onPointerUp={()=>{drag.current=null;onChange({...block,width});setPreviewWidth(undefined)}}
          onPointerCancel={()=>{drag.current=null;setPreviewWidth(undefined)}}
          onKeyDown={e=>{if(['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();onChange({...block,width:clamp(width+(e.key==='ArrowRight'?10:-10))})}}}/>}
      </div>
      <figcaption>{title}</figcaption>
    </div>
  </figure>
}
