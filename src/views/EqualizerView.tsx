import { useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { EQ_BANDS, EQ_PRESETS, EQ_RANGE } from '../audio/eq'
import { clamp } from '../lib/format'
import { Visualizer } from '../components/Visualizer'
import { useWindowFocus } from '../lib/useFocus'

const BAND_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k']

function BandSlider({ value, onChange, label }: { value: number; onChange: (next: number) => void; label: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)

  const setFromEvent = (clientY: number) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    const ratio = 1 - clamp((clientY - rect.top) / rect.height, 0, 1)
    onChange(Math.round((ratio * EQ_RANGE * 2 - EQ_RANGE) * 2) / 2)
  }

  const ratio = value / EQ_RANGE
  const fillHeight = Math.abs(ratio) * 50
  const fillBottom = value >= 0 ? 50 : 50 - fillHeight
  const knobBottom = 50 + ratio * 50

  return (
    <div className="band">
      <span className="band__value">{value > 0 ? '+' : ''}{value.toFixed(0)}</span>
      <div
        ref={ref}
        className={`band__track${dragging ? ' is-dragging' : ''}`}
        role="slider"
        tabIndex={0}
        aria-label={`${label} Hz`}
        aria-valuemin={-EQ_RANGE}
        aria-valuemax={EQ_RANGE}
        aria-valuenow={value}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDragging(true)
          setFromEvent(event.clientY)
        }}
        onPointerMove={(event) => {
          if (dragging) setFromEvent(event.clientY)
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp') { event.preventDefault(); onChange(clamp(value + 1, -EQ_RANGE, EQ_RANGE)) }
          if (event.key === 'ArrowDown') { event.preventDefault(); onChange(clamp(value - 1, -EQ_RANGE, EQ_RANGE)) }
          if (event.key === 'Home') { event.preventDefault(); onChange(0) }
        }}
      >
        <span className="band__zero" />
        <span className="band__fill" style={{ height: `${fillHeight}%`, bottom: `${fillBottom}%` }} />
        <span className="band__knob" style={{ bottom: `${knobBottom}%` }} />
      </div>
      <span className="band__label">{label}</span>
    </div>
  )
}

function responsePath(gains: number[], width: number, height: number): string {
  const points = gains.map((gain, index) => ({
    x: (index / (gains.length - 1)) * width,
    y: height / 2 - (gain / EQ_RANGE) * (height / 2 - 14),
  }))
  return points.reduce((path, point, index) => {
    if (index === 0) return `M${point.x},${point.y}`
    const prev = points[index - 1]
    const cx = (prev.x + point.x) / 2
    return `${path} C${cx},${prev.y} ${cx},${point.y} ${point.x},${point.y}`
  }, '')
}

export function EqualizerView() {
  const { eq, setEq, setEqBand, preamp, setPreamp, t, locale, playing } = useStore()
  const focused = useWindowFocus()
  const width = 620
  const height = 132
  const path = useMemo(() => responsePath(eq, width, height), [eq])
  const activePreset = useMemo(
    () => EQ_PRESETS.find((preset) => preset.gains.every((gain, index) => Math.abs(gain - eq[index]) < 0.6))?.id ?? 'custom',
    [eq],
  )

  return (
    <div className="view view--eq">
      <p className="lede">{t('eq.subtitle')}</p>

      <div className="eq">
        <div className="eq__board">
          <div className="eq__curve">
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((line) => {
                const y = (line / 4) * height
                return <line key={line} x1={0} y1={y} x2={width} y2={y} className="eq__grid" />
              })}
              <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
            <div className="eq__scale">
              <span>+{EQ_RANGE}</span><span>0</span><span>-{EQ_RANGE}</span>
            </div>
          </div>

          <div className="eq__bands">
            {EQ_BANDS.map((freq, index) => (
              <BandSlider
                key={freq}
                value={eq[index] ?? 0}
                label={BAND_LABELS[index]}
                onChange={(next) => setEqBand(index, next)}
              />
            ))}
          </div>

          <div className="eq__live">
            <Visualizer variant="bars" bars={72} height={42} idle={!playing || !focused} />
            <span className="eq__live-label">{playing ? t('eq.live') : t('eq.liveIdle')}</span>
          </div>
        </div>

        <aside className="eq__side">
          <section>
            <h2 className="h2">{t('eq.presets')}</h2>
            <div className="presets">
              {EQ_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  className={`preset${activePreset === preset.id ? ' is-active' : ''}`}
                  onClick={() => setEq(preset.gains)}
                >
                  <span className="preset__name">{preset.label[locale]}</span>
                  <svg viewBox="0 0 80 24" className="preset__spark" aria-hidden="true">
                    <path d={`${responsePath(preset.gains, 80, 24)} L80,24 L0,24 Z`} fill="currentColor" opacity="0.1" />
                    <path d={responsePath(preset.gains, 80, 24)} fill="none" stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                </button>
              ))}
            </div>
          </section>

          <section className="preamp">
            <div className="preamp__head">
              <h2 className="h2">{t('eq.preamp')}</h2>
              <span className="preamp__value">{preamp > 0 ? '+' : ''}{preamp.toFixed(0)} dB</span>
            </div>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              value={preamp}
              onChange={(event) => setPreamp(Number(event.target.value))}
              aria-label={t('eq.preamp')}
            />
            <button className="btn btn--ghost" onClick={() => { setEq(EQ_BANDS.map(() => 0)); setPreamp(0) }}>
              {t('eq.reset')}
            </button>
          </section>

          <p className="note">{t('eq.hint')}</p>
        </aside>
      </div>
    </div>
  )
}
