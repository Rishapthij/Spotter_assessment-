import { useEffect, useRef, useState } from 'react'
import {
  CloudRain,
  Eye,
  EyeOff,
  Layers,
  Pause,
  Play,
  ShieldAlert,
  Snowflake,
  Wind,
} from 'lucide-react'
import { formatEta } from '../utils/formatters'

const MODES = [
  {
    id: 'risk',
    label: 'Combined Risk',
    Icon: ShieldAlert,
    activeClass: 'bg-gradient-to-r from-emerald-500 via-amber-500 to-rose-500 text-slate-950 font-semibold shadow-md shadow-amber-500/20',
    iconClass: 'text-emerald-400',
  },
  {
    id: 'wind',
    label: 'Wind',
    Icon: Wind,
    activeClass: 'bg-gradient-to-r from-teal-500 to-cyan-400 text-slate-950 font-semibold shadow-md shadow-cyan-500/25',
    iconClass: 'text-cyan-400',
  },
  {
    id: 'rain',
    label: 'Rain',
    Icon: CloudRain,
    activeClass: 'bg-gradient-to-r from-sky-500 to-indigo-600 text-white font-semibold shadow-md shadow-indigo-500/25',
    iconClass: 'text-sky-400',
  },
  {
    id: 'snow',
    label: 'Snow',
    Icon: Snowflake,
    activeClass: 'bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 text-white font-semibold shadow-md shadow-purple-500/25',
    iconClass: 'text-purple-400',
  },
]

export default function ForecastSlider({
  heatmap,
  hourOffset,
  onHourChange,
  layerMode,
  onLayerModeChange,
  heatmapVisible,
  onToggleHeatmap,
}) {
  const [playing, setPlaying] = useState(false)
  const [speedMs, setSpeedMs] = useState(450)
  const rafRef = useRef(null)

  useEffect(() => {
    if (!playing) return undefined
    const id = setInterval(() => {
      onHourChange((prev) => (prev >= 48 ? 0 : prev + 1))
    }, speedMs)
    return () => clearInterval(id)
  }, [playing, speedMs, onHourChange])

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  if (!heatmap || !heatmap.frames || heatmap.frames.length === 0) return null

  const activeFrame = heatmap.frames[hourOffset] || heatmap.frames[0]
  const { local, utc } = formatEta(activeFrame.timestamp_utc)
  const avail = activeFrame.available_points_count
  const total = activeFrame.total_points_count

  const handleSliderInput = (e) => {
    const nextVal = Number(e.target.value)
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      onHourChange(nextVal)
    })
  }

  return (
    <div className="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-950/92 px-4 py-3 shadow-2xl backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause forecast playback' : 'Play forecast playback'}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500 text-slate-950 transition hover:bg-sky-400"
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSpeedMs((s) => (s === 450 ? 220 : 450))}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:border-slate-500"
          >
            {speedMs === 220 ? '2x' : '1x'}
          </button>

          <div className="ml-1">
            <div className="text-xs font-bold text-slate-100">
              +{hourOffset}h Forecast · <span className="text-sky-300">{local}</span>
            </div>
            <div className="text-[10px] text-slate-400">
              {utc} · Corridor data: {avail}/{total} grid points
              {avail === 0 && ' (Unavailable)'}
              {avail > 0 && avail < total && ' (Partial)'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 text-slate-400" />
          {MODES.map((m) => {
            const Icon = m.Icon
            const isActive = layerMode === m.id
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onLayerModeChange(m.id)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  isActive
                    ? m.activeClass
                    : 'border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:bg-slate-800'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-current' : m.iconClass}`} />
                <span>{m.label}</span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={onToggleHeatmap}
            className={`ml-1 flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
              heatmapVisible
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500'
            }`}
          >
            {heatmapVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            Heatmap
          </button>
        </div>
      </div>

      <div className="mt-2.5 flex items-center gap-3">
        <span className="w-8 text-[11px] font-semibold text-slate-400">0h</span>
        <input
          type="range"
          min="0"
          max="48"
          step="1"
          value={hourOffset}
          onChange={handleSliderInput}
          className="h-2 w-full cursor-pointer accent-sky-400"
        />
        <span className="w-8 text-right text-[11px] font-semibold text-slate-400">48h</span>
      </div>
    </div>
  )
}
