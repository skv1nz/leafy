import { memo, useEffect, useRef } from 'react'
import { engine } from '../audio/engine'

type Props = {
  variant?: 'bars' | 'ring'
  bars?: number
  height?: number
  idle?: boolean
}

export const Visualizer = memo(function Visualizer({ variant = 'bars', bars = 56, height = 120, idle = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const count = variant === 'ring' ? 96 : bars
    const smooth = new Float32Array(count)
    // Live audio gets a smooth 18 fps; the idle decorative pulse is fine at 4 fps and costs far less.
    // Eighteen is where the ring stops looking steppy and where the software rasteriser stops
    // noticing: every frame here is a full-window composite on this machine.
    // Fourteen frames a second is past the point where the eye sees individual bars, and every
    // frame is a full canvas raster; the four idle frames only keep the glow alive.
    const STEP_MS = idle ? 1000 / 4 : 1000 / 14
    let frame = 0
    let timer = 0
    let lastDraw = 0
    let tick = 0
    let accent = '#7fd8a6'
    let glow = '#6ea8ff'
 let visible = !document.hidden
 // display:none is not a paint, but the old timer went on fetching a spectrum and clearing a 1×1
 // canvas. The observer catches the responsive side panel and any future hidden host.
 let onScreen = true
 let overlayOpen = document.body.classList.contains('lyrics-full-open')
 // Hidden windows, the cinema overlay and a paused, idle visualiser stop the timer instead of
 // firing an empty frame. The overlay is opaque, so drawing beneath it is wasted CPU.
 let looping = false
 let gradient: CanvasGradient | null = null
 let gradientKey = ''
 let sleeping = false

    const readColors = () => {
      const styles = getComputedStyle(canvas)
      accent = styles.getPropertyValue('--accent').trim() || '#7fd8a6'
      glow = styles.getPropertyValue('--glow').trim() || '#6ea8ff'
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.floor(rect.width * dpr))
      canvas.height = Math.max(1, Math.floor(rect.height * dpr))
    }
    resize()
    readColors()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
 const intersection = new IntersectionObserver((entries) => {
 const next = entries.some((entry) => entry.isIntersecting)
 if (next === onScreen) return
 onScreen = next
 lastDraw = 0
 if (onScreen) { sleeping = false; wake() }
 else stop()
 }, { threshold: 0.01 })
 intersection.observe(canvas)
 const onVisibility = () => {
 visible = !document.hidden
 lastDraw = 0
 sleeping = false
 if (visible) wake()
 else stop()
 }
 document.addEventListener('visibilitychange', onVisibility)
 const overlayObserver = new MutationObserver(() => {
   const covered = document.body.classList.contains('lyrics-full-open')
   if (covered === overlayOpen) return
   overlayOpen = covered
   lastDraw = 0
   if (covered) stop()
   else if (!idle) { sleeping = false; wake() }
 })
 overlayObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })

    const render = (time: number) => {
      // Timer-driven, not rAF: nothing here needs to be synced to the 60 Hz compositor,
 // Hidden windows and a paused visualiser stop the timer instead of firing empty frames.
 sleeping = idle || !visible || !onScreen || overlayOpen
 if (sleeping) { looping = false; return }
 timer = window.setTimeout(() => render(performance.now()), STEP_MS)
 if (time - lastDraw < STEP_MS) return
      lastDraw = time
      tick += 1
      if (tick % 60 === 0) readColors()
      const width = canvas.width
      const canvasHeight = canvas.height
      if (width < 2 || canvasHeight < 2) return
      ctx.clearRect(0, 0, width, canvasHeight)
      const spectrum = engine.spectrum()
      const t = time / 1000
      const live = Boolean(spectrum) && !idle

      if (variant === 'bars') {
        const gap = Math.max(1, width / bars / 4)
        const barWidth = (width - gap * (bars - 1)) / bars
 // The gradient is rebuilt only when the colours change: a fresh one every frame
 // made the rasteriser re-parse the style object eighteen times a second.
 if (!gradient || gradientKey !== accent + glow + canvasHeight) {
 gradient = ctx.createLinearGradient(0, canvasHeight, 0, 0)
 gradient.addColorStop(0, accent)
 gradient.addColorStop(0.6, accent)
 gradient.addColorStop(1, glow)
 gradientKey = accent + glow + canvasHeight
 }
        // One path for every bar: a single fill instead of one draw call per bar.
        const path = new Path2D()
        for (let i = 0; i < bars; i += 1) {
          let value = 0.07 + Math.sin(t * 1.1 + i * 0.35) * 0.025
          if (live && spectrum) {
            const index = Math.floor(Math.pow(i / bars, 1.7) * spectrum.length * 0.72)
            value = spectrum[Math.max(0, Math.min(spectrum.length - 1, index))] / 255
            value = Math.pow(value, 0.85)
          }
          smooth[i] = smooth[i] * 0.7 + value * 0.3
          const barHeight = Math.max(2 * dpr, smooth[i] * canvasHeight * 0.92)
          const x = i * (barWidth + gap)
          const y = canvasHeight - barHeight
          const radius = Math.min(barWidth / 2, 4 * dpr)
          // Fifty-six rounded rectangles are fifty-six arcs per frame; when the bar is only a few
          // pixels wide the corner is invisible, and a plain rect is one path command.
          if (radius >= 1.5) path.roundRect(x, y, barWidth, barHeight, radius)
          else path.rect(x, y, barWidth, barHeight)
        }
        ctx.fillStyle = gradient
        ctx.fill(path)
        return
      }

      const cx = width / 2
      const cy = canvasHeight / 2
      const size = Math.min(width, canvasHeight)
      const inner = size * 0.335
      const maxLen = size * 0.15
      ctx.lineCap = 'round'
      // Group the spokes by colour and quantised alpha, then stroke each group once:
      // ~20 draw calls instead of one per spoke, which is what the software rasteriser notices.
      const groups = new Map<string, number[]>()
      const widths = new Map<string, number>()
      for (let i = 0; i < count; i += 1) {
        const angle = (i / count) * Math.PI * 2 - Math.PI / 2
        let value = 0.12 + Math.sin(t * 0.9 + i * 0.3) * 0.04
        if (live && spectrum) {
          const mapped = Math.abs(i / count - 0.5) * 2
          const index = Math.floor((1 - mapped) * spectrum.length * 0.55)
          value = spectrum[Math.max(0, Math.min(spectrum.length - 1, index))] / 255
          value = Math.min(1.25, Math.pow(value, 0.55) * 1.3)
        }
        smooth[i] = smooth[i] * 0.78 + value * 0.22
        const pulse = 0.6 + Math.sin(t * 1.4 + i * 0.2) * 0.12
        const len = maxLen * smooth[i] * pulse
        const x1 = cx + Math.cos(angle) * inner
        const y1 = cy + Math.sin(angle) * inner
        const x2 = cx + Math.cos(angle) * (inner + Math.max(2 * dpr, len))
        const y2 = cy + Math.sin(angle) * (inner + Math.max(2 * dpr, len))
        const alpha = Math.round(Math.min(1, 0.42 + smooth[i] * 0.7) * 10) / 10
        const key = `${i % 2}:${alpha}`
        const segments = groups.get(key)
        if (segments) segments.push(x1, y1, x2, y2)
        else groups.set(key, [x1, y1, x2, y2])
        widths.set(key, Math.max(1.4 * dpr, ((Math.PI * inner) / count) * 0.55))
      }
      groups.forEach((segments, key) => {
        const [tone, alpha] = key.split(':')
        ctx.strokeStyle = tone === '0' ? accent : glow
        ctx.globalAlpha = Number(alpha)
        ctx.lineWidth = widths.get(key) ?? 1.5 * dpr
        ctx.beginPath()
        for (let i = 0; i < segments.length; i += 4) {
          ctx.moveTo(segments[i], segments[i + 1])
          ctx.lineTo(segments[i + 2], segments[i + 3])
        }
        ctx.stroke()
      })
      ctx.globalAlpha = 1
    }

 const wake = () => {
 if (looping || sleeping || !visible || !onScreen || overlayOpen) return
 looping = true
 render(performance.now())
 }

 const stop = () => {
 looping = false
 window.clearTimeout(timer)
 }

 // A paused visualiser paints one frame and then leaves the CPU alone.
 if (idle) { sleeping = true; render(performance.now()); sleeping = false }
 else wake()

    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      observer.disconnect()
 intersection.disconnect()
      overlayObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [bars, variant, idle])

  return (
    <canvas
      ref={canvasRef}
      className={variant === 'ring' ? 'viz viz--ring' : 'viz'}
      style={{ height }}
      aria-hidden="true"
    />
  )
})
