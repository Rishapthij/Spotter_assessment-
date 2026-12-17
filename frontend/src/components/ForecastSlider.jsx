import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  CloudRain,
  Eye,
  EyeOff,
  Layers,
  Link2,
  Pause,
  Play,
  ShieldAlert,
  Snowflake,
  Truck,
  Unlink,
  Wind,
} from 'lucide-react'
import { formatDuration, formatEta } from '../utils/formatters'

const MODES = [
  {
    id: 'risk',
    label: 'Combined Risk',
    Icon: ShieldAlert,
    darkActive:
      'border-[#34D399] bg-[#10B981] text-[#080f1c] font-semibold shadow-md shadow-[#10B981]/30',
    lightActive:
      'border-[#047857] bg-[#059669] text-white font-semibold shadow-md shadow-[#059669]/25',
    darkIcon: 'text-[#34D399]',
    lightIcon: 'text-[#059669]',
  },
  {
    id: 'wind',
    label: 'Wind',
    Icon: Wind,
    darkActive:
      'border-[#67E8F9] bg-[#22D3EE] text-[#080f1c] font-semibold shadow-md shadow-[#22D3EE]/30',
    lightActive:
      'border-[#0369A1] bg-[#0284C7] text-white font-semibold shadow-md shadow-[#0284C7]/25',
    darkIcon: 'text-[#22D3EE]',
    lightIcon: 'text-[#0284C7]',
  },
  {
    id: 'rain',
    label: 'Rain',
    Icon: CloudRain,
    darkActive:
      'border-[#60A5FA] bg-[#3B82F6] text-white font-semibold shadow-md shadow-[#3B82F6]/30',
    lightActive:
      'border-[#1E40AF] bg-[#1D4ED8] text-white font-semibold shadow-md shadow-[#1D4ED8]/25',
    darkIcon: 'text-[#60A5FA]',
    lightIcon: 'text-[#2563EB]',
  },
  {
    id: 'snow',
    label: 'Snow',
    Icon: Snowflake,
    darkActive:
      'border-[#C084FC] bg-[#A855F7] text-white font-semibold shadow-md shadow-[#A855F7]/35',
    lightActive:
      'border-[#6D28D9] bg-[#7C3AED] text-white font-semibold shadow-md shadow-[#7C3AED]/25',
    darkIcon: 'text-[#C084FC]',
    lightIcon: 'text-[#7C3AED]',
  },
]

function frameSeverityColor(frame) {
  if (!frame || frame.available_points_count === 0) return '#475569'
  const risks = frame.metrics?.risk || []
  let maxRisk = 0
  for (let i = 0; i < risks.length; i += 1) {
    const v = risks[i]
    if (v != null && v > maxRisk) maxRisk = v
  }
  if (maxRisk >= 0.99) return '#C084FC'
  if (maxRisk >= 0.85) return '#EF4444'
  if (maxRisk >= 0.6) return '#F97316'
  if (maxRisk >= 0.35) return '#FBBF24'
  return '#10B981'
}

export default function ForecastSlider({
  heatmap,
  hourOffset,
  onHourChange,
  activeRoute,
  journeySeconds = 0,
  onJourneySecondsChange,
  syncTripTime = true,
  onToggleSyncTripTime,
  layerMode,
  onLayerModeChange,
  heatmapVisible,
  onToggleHeatmap,
  profileOpen,
  onToggleProfile,
  theme = 'dark',
}) {
  const isLight = theme === 'light'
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

  const windowStrip = useMemo(() => {
    if (!heatmap?.frames?.length) return []
    return heatmap.frames.map((frame) => ({
      hour: frame.hour_offset,
      color: frameSeverityColor(frame),
    }))
  }, [heatmap])

  if (!heatmap || !heatmap.frames || heatmap.frames.length === 0) return null

  const activeFrame = heatmap.frames[hourOffset] || heatmap.frames[0]
  const { local, utc } = formatEta(activeFrame.timestamp_utc)
  const avail = activeFrame.available_points_count
  const total = activeFrame.total_points_count
  const progressPct = Math.max(0, Math.min(100, (hourOffset / 48) * 100))

  const handleSliderInput = (e) => {
    const nextVal = Number(e.target.value)
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      onHourChange(nextVal)
    })
  }

  return (
    <div className="glass-panel-dark pointer-events-auto rounded-2xl px-3 py-2.5 sm:px-4 sm:py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause forecast playback' : 'Play forecast playback'}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-[var(--accent-contrast)] shadow-md transition hover:opacity-90"
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSpeedMs((s) => (s === 450 ? 220 : 450))}
            className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1 font-mono text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)]/60 hover:text-[var(--accent-secondary)]"
          >
            {speedMs === 220 ? '2x' : '1x'}
          </button>

          <div className="ml-0.5">
            <div className="font-mono text-xs font-semibold text-[var(--text-primary)]">
              +{hourOffset}h Forecast ·{' '}
              <span className="text-[var(--accent-primary)]">{local}</span>
            </div>
            <div className="font-mono text-[10px] text-[var(--text-secondary)]">
              {utc} · Weather Snapshot: {avail}/{total} pts
              {avail === 0 && ' (Unavailable)'}
              {avail > 0 && avail < total && ' (Partial)'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <Layers className="hidden h-3.5 w-3.5 text-[var(--text-muted)] sm:block" />
          {MODES.map((m) => {
            const Icon = m.Icon
            const isActive = layerMode === m.id
            const activeCls = isLight ? m.lightActive : m.darkActive
            const idleIconCls = isLight ? m.lightIcon : m.darkIcon
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onLayerModeChange(m.id)}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  isActive
                    ? activeCls
                    : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-secondary)] hover:bg-[var(--hud-pill-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-current' : idleIconCls}`} />
                <span>{m.label}</span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={onToggleHeatmap}
            className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              heatmapVisible
                ? isLight
                  ? 'border-[#0284C7] bg-[#0284C7]/15 text-[#0369A1] font-semibold'
                  : 'border-[#38BDF8]/70 bg-[#38BDF8]/18 text-[#A5F3FC] hover:bg-[#38BDF8]/25'
                : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {heatmapVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            Heatmap
          </button>
          <button
            type="button"
            onClick={onToggleProfile}
            title="Toggle route weather cross-section chart"
            className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              profileOpen
                ? isLight
                  ? 'border-[#6D28D9] bg-[#7C3AED] text-white font-semibold'
                  : 'border-[#C084FC] bg-[#A855F7]/25 text-[#E9D5FF] font-semibold'
                : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Activity
              className={`h-3.5 w-3.5 ${
                profileOpen ? 'text-current' : isLight ? 'text-[#7C3AED]' : 'text-[#C084FC]'
              }`}
            />
            Profile
          </button>
        </div>
      </div>

      {/* 48-Hour Corridor Storm Window Strip */}
      {windowStrip.length > 0 && (
        <div
          className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--hud-pill-bg)]"
          title="48h corridor peak storm window (click any hour to jump)"
        >
          {windowStrip.map((slot) => (
            <button
              key={slot.hour}
              type="button"
              onClick={() => onHourChange(slot.hour)}
              aria-label={`Jump to +${slot.hour}h forecast`}
              style={{ backgroundColor: slot.color, opacity: slot.hour === hourOffset ? 1 : 0.7 }}
              className="h-full flex-1 transition-opacity hover:opacity-100"
            />
          ))}
        </div>
      )}

      <div className="mt-1 flex items-center gap-2.5 py-1">
        <span className="w-7 font-mono text-[10px] font-semibold text-[var(--text-muted)]">0h</span>
        <input
          type="range"
          min="0"
          max="48"
          step="1"
          value={hourOffset}
          onChange={handleSliderInput}
          aria-label="Forecast hour offset"
          style={{
            background: `linear-gradient(90deg, var(--accent-primary) ${progressPct}%, var(--slider-track-rest) ${progressPct}%)`,
          }}
          className="atmo-slider w-full cursor-pointer"
        />
        <span className="w-7 text-right font-mono text-[10px] font-semibold text-[var(--text-muted)]">
          48h
        </span>
      </div>

      {activeRoute && (
        <div className="mt-1.5 border-t border-[var(--glass-border)] pt-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
            <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <Truck className="h-3.5 w-3.5 shrink-0 text-[#FACC15]" />
              <span>
                Journey Progress:{' '}
                <strong className="text-[var(--text-primary)]">
                  {Math.round(
                    Math.min(100, (journeySeconds / Math.max(activeRoute.total_seconds || 1, 1)) * 100),
                  )}
                  %
                </strong>{' '}
                ·{' '}
                {(
                  (Math.min(journeySeconds, activeRoute.total_seconds || 0) /
                    Math.max(activeRoute.total_seconds || 1, 1)) *
                  (activeRoute.total_miles || 0)
                ).toFixed(0)}{' '}
                / {(activeRoute.total_miles || 0).toFixed(0)} mi (
                {formatDuration(Math.min(journeySeconds, activeRoute.total_seconds || 0))} /{' '}
                {formatDuration(activeRoute.total_seconds || 0)})
              </span>
            </div>
            <button
              type="button"
              onClick={onToggleSyncTripTime}
              title={
                syncTripTime
                  ? 'Truck position advances with Forecast Hour (click to scrub truck independently)'
                  : 'Truck position & Forecast Weather are independent (click to sync to trip-time model)'
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[9.5px] font-semibold transition ${
                syncTripTime
                  ? 'border-[var(--accent-primary)]/60 bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]'
                  : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {syncTripTime ? <Link2 className="h-3 w-3" /> : <Unlink className="h-3 w-3" />}
              <span>{syncTripTime ? 'Synced to Forecast' : 'Independent'}</span>
            </button>
          </div>
          <div className="mt-1 flex items-center gap-2.5">
            <span className="w-7 font-mono text-[10px] font-semibold text-[var(--text-muted)]">0%</span>
            <input
              type="range"
              min="0"
              max={Math.max(1, Math.round(activeRoute.total_seconds || 1))}
              step={Math.max(60, Math.round((activeRoute.total_seconds || 3600) / 120))}
              value={Math.min(journeySeconds, Math.round(activeRoute.total_seconds || 1))}
              onChange={(e) => onJourneySecondsChange?.(Number(e.target.value))}
              aria-label="Truck journey progress along route"
              style={{
                background: (() => {
                  const jPct = Math.max(
                    0,
                    Math.min(
                      100,
                      (journeySeconds / Math.max(activeRoute.total_seconds || 1, 1)) * 100,
                    ),
                  )
                  return `linear-gradient(90deg, #FACC15 ${jPct}%, var(--slider-track-rest) ${jPct}%)`
                })(),
              }}
              className="atmo-slider w-full cursor-pointer"
            />
            <span className="w-7 text-right font-mono text-[10px] font-semibold text-[var(--text-muted)]">
              100%
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
