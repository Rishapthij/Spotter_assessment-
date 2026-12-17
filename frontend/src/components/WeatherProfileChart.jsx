import { useMemo, useState } from 'react'
import { Activity, X } from 'lucide-react'
import { RISK_META, formatEta } from '../utils/formatters'

const CHART_METRICS = [
  { id: 'wind', label: 'Wind (mph)', unit: 'mph', color: '#38BDF8', maxFloor: 60 },
  { id: 'rain', label: 'Rain (in/hr)', unit: 'in/hr', color: '#60A5FA', maxFloor: 1.1 },
  { id: 'snow', label: 'Snow (in/hr)', unit: 'in/hr', color: '#C084FC', maxFloor: 3.2 },
]

function getThresholdsForMetric(metricId, loadWeightLb) {
  if (metricId === 'wind') {
    const highLabel =
      loadWeightLb > 40000 ? '35 mph (Severe w/ load)' : '35 mph (High)'
    const sevLabel =
      loadWeightLb > 30000 ? '45 mph (No Travel w/ load)' : '45 mph (Severe)'
    return [
      { value: 25, label: '25 Mod', color: '#FBBF24' },
      { value: 35, label: highLabel, color: loadWeightLb > 40000 ? '#EF4444' : '#F97316' },
      { value: 45, label: sevLabel, color: loadWeightLb > 30000 ? '#C084FC' : '#EF4444' },
      { value: 55, label: '55 No Travel', color: '#C084FC' },
    ]
  }
  if (metricId === 'rain') {
    return [
      { value: 0.1, label: '0.10 Mod', color: '#FBBF24' },
      { value: 0.25, label: '0.25 High', color: '#F97316' },
      { value: 0.5, label: '0.50 Sev', color: '#EF4444' },
      { value: 1.0, label: '1.00 No Trv', color: '#C084FC' },
    ]
  }
  return [
    { value: 0.5, label: '0.50 Mod', color: '#FBBF24' },
    { value: 1.0, label: '1.00 High', color: '#F97316' },
    { value: 2.0, label: '2.00 Sev', color: '#EF4444' },
    { value: 3.0, label: '3.00 No Trv', color: '#C084FC' },
  ]
}

function readMetric(cp, metricId) {
  const wx = cp.weather || {}
  if (cp.weather_status !== 'available') return null
  if (metricId === 'wind') return wx.wind_mph
  if (metricId === 'rain') return wx.rain_in_hr
  return wx.snow_in_hr
}

function interpolateRigMilepost(checkpoints, journeySeconds) {
  if (!checkpoints?.length) return null
  const targetSec = Math.max(0, journeySeconds)
  const last = checkpoints[checkpoints.length - 1]
  if (targetSec <= 0) return 0
  if (targetSec >= last.cumulative_seconds) return last.milepost
  for (let i = 0; i < checkpoints.length - 1; i += 1) {
    const a = checkpoints[i]
    const b = checkpoints[i + 1]
    if (targetSec <= b.cumulative_seconds) {
      const span = b.cumulative_seconds - a.cumulative_seconds
      const t = span > 0 ? Math.max(0, Math.min(1, (targetSec - a.cumulative_seconds) / span)) : 0
      return a.milepost + (b.milepost - a.milepost) * t
    }
  }
  return null
}

export default function WeatherProfileChart({
  route,
  loadWeightLb,
  hourOffset = 0,
  journeySeconds,
  hoveredCheckpointIndex,
  onHoverCheckpoint,
  onSelectCheckpoint,
  onClose,
}) {
  const [metricId, setMetricId] = useState('wind')

  const checkpoints = useMemo(() => route?.checkpoints || [], [route])
  const totalMiles = Math.max(route?.total_miles || 1, 1)
  const metricMeta = CHART_METRICS.find((m) => m.id === metricId) || CHART_METRICS[0]

  const { points, yMax, thresholds } = useMemo(() => {
    const vals = checkpoints.map((cp) => readMetric(cp, metricId)).filter((v) => v != null)
    const peak = vals.length ? Math.max(...vals) : 0
    const thr = getThresholdsForMetric(metricId, loadWeightLb || 0)
    const computedMax = Math.max(metricMeta.maxFloor, peak * 1.12)

    const W = 680
    const H = 128
    const padL = 36
    const padR = 14
    const padT = 10
    const padB = 22
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const pts = checkpoints.map((cp) => {
      const val = readMetric(cp, metricId)
      const x = padL + (cp.milepost / totalMiles) * plotW
      const y = val != null ? padT + plotH - (val / computedMax) * plotH : null
      return { cp, val, x, y }
    })

    return { points: pts, yMax: computedMax, thresholds: thr }
  }, [checkpoints, metricId, loadWeightLb, metricMeta.maxFloor, totalMiles])

  if (!route || checkpoints.length < 2) return null

  const W = 680
  const H = 128
  const padL = 36
  const padR = 14
  const padT = 10
  const padB = 22
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const lineSegments = []
  let currentRun = []
  for (const pt of points) {
    if (pt.y != null) {
      currentRun.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    } else if (currentRun.length > 0) {
      lineSegments.push(currentRun.join(' '))
      currentRun = []
    }
  }
  if (currentRun.length > 0) lineSegments.push(currentRun.join(' '))

  const activePoint =
    points.find((p) => p.cp.index === hoveredCheckpointIndex) || null

  const effectiveJourneySec = journeySeconds ?? hourOffset * 3600
  const rigMilepost = interpolateRigMilepost(checkpoints, effectiveJourneySec)
  const rigX = rigMilepost != null ? padL + (rigMilepost / totalMiles) * plotW : null

  const handleSvgPointer = (e) => {
    const svg = e.currentTarget
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return
    const relX = ((e.clientX - rect.left) / rect.width) * W
    let nearest = points[0]
    let minDx = Infinity
    for (const pt of points) {
      const dx = Math.abs(pt.x - relX)
      if (dx < minDx) {
        minDx = dx
        nearest = pt
      }
    }
    if (nearest) onHoverCheckpoint(nearest.cp.index)
  }

  return (
    <div className="glass-panel-dark pointer-events-auto rounded-2xl px-3.5 py-2.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
            Atmospheric Cross-Section · {route.name.split('(')[0].trim()}
          </span>
          {activePoint && (
            <span className="hidden rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent-secondary)] md:inline-block">
              Mi {activePoint.cp.milepost.toFixed(0)} ·{' '}
              {activePoint.val != null
                ? `${activePoint.val.toFixed(metricId === 'wind' ? 1 : 2)} ${metricMeta.unit}`
                : 'Unavailable'}{' '}
              · {activePoint.cp.risk_level} · {formatEta(activePoint.cp.eta_utc).local}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {CHART_METRICS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMetricId(m.id)}
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium transition ${
                metricId === m.id
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/20 text-[var(--accent-secondary)]'
                  : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-secondary)] hover:bg-[var(--hud-pill-hover)]'
              }`}
            >
              {m.id.toUpperCase()}
            </button>
          ))}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close weather profile"
            className="ml-1 rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] p-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-28 w-full cursor-crosshair select-none"
        onMouseMove={handleSvgPointer}
        onMouseLeave={() => onHoverCheckpoint(null)}
        onClick={() => {
          if (activePoint) onSelectCheckpoint(route.route_id, activePoint.cp.index)
        }}
      >
        {/* Threshold reference lines */}
        {thresholds.map((t) => {
          if (t.value > yMax) return null
          const y = padT + plotH - (t.value / yMax) * plotH
          return (
            <g key={t.label}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke={t.color}
                strokeOpacity="0.38"
                strokeDasharray="4 4"
                strokeWidth="1"
              />
              <text
                x={padL - 4}
                y={y + 3}
                textAnchor="end"
                fill="currentColor"
                fillOpacity="0.65"
                fontSize="8.5"
                fontFamily="JetBrains Mono, monospace"
              >
                {t.value}
              </text>
            </g>
          )
        })}

        {/* Baseline axis */}
        <line
          x1={padL}
          y1={padT + plotH}
          x2={W - padR}
          y2={padT + plotH}
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeWidth="1"
        />

        {/* Metric polyline */}
        {lineSegments.map((ptsStr, idx) => (
          <polyline
            key={idx}
            fill="none"
            stroke={metricMeta.color}
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={ptsStr}
          />
        ))}

        {/* Checkpoint dots colored by ETA risk */}
        {points.map((pt) => {
          if (pt.y == null) return null
          const meta = RISK_META[pt.cp.risk_level] || RISK_META.Unavailable
          const isHovered = pt.cp.index === hoveredCheckpointIndex
          return (
            <circle
              key={pt.cp.index}
              cx={pt.x}
              cy={pt.y}
              r={isHovered ? 4.8 : 2.8}
              fill={meta.color}
              stroke="#080f1c"
              strokeWidth={isHovered ? 1.8 : 1}
            />
          )
        })}

        {/* Synced 18-Wheeler Rig Position at +Xh */}
        {rigX != null && (
          <g>
            <line
              x1={rigX}
              y1={padT}
              x2={rigX}
              y2={padT + plotH}
              stroke="#FACC15"
              strokeWidth="1.6"
              strokeDasharray="3 2"
            />
            <rect
              x={Math.min(W - padR - 44, Math.max(padL, rigX - 20))}
              y={padT}
              width="40"
              height="13"
              rx="3"
              fill="#080f1c"
              stroke="#FACC15"
              strokeWidth="1"
            />
            <text
              x={Math.min(W - padR - 24, Math.max(padL + 20, rigX))}
              y={padT + 9.2}
              textAnchor="middle"
              fill="#FACC15"
              fontSize="7.5"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              RIG {Math.round(rigMilepost)}
            </text>
          </g>
        )}

        {/* Hover reticle line */}
        {activePoint && (
          <line
            x1={activePoint.x}
            y1={padT}
            x2={activePoint.x}
            y2={padT + plotH}
            stroke="#A5F3FC"
            strokeOpacity="0.6"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}

        {/* X-axis milepost labels */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const x = padL + frac * plotW
          const mi = Math.round(frac * totalMiles)
          return (
            <text
              key={frac}
              x={x}
              y={H - 5}
              textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'}
              fill="currentColor"
              fillOpacity="0.65"
              fontSize="8.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {mi} mi
            </text>
          )
        })}
      </svg>

      {activePoint && (
        <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[#A5F3FC] md:hidden">
          <span>
            Mi {activePoint.cp.milepost.toFixed(0)} · {activePoint.cp.risk_level}
          </span>
          <span>
            {activePoint.val != null
              ? `${activePoint.val.toFixed(metricId === 'wind' ? 1 : 2)} ${metricMeta.unit}`
              : 'Unavailable'}{' '}
            (tap to inspect)
          </span>
        </div>
      )}
    </div>
  )
}
