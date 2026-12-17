import { useEffect, useMemo, useState } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Info,
  MapPin,
  Route,
  TrendingUp,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { RISK_META, formatDuration, formatEta, getRouteStyleMeta } from '../utils/formatters'

const RISK_PRIORITY = {
  'No Travel': 5,
  Severe: 4,
  High: 3,
  Moderate: 2,
  Unavailable: 1,
  Low: 0,
}

const BAR_CATEGORIES = [
  { key: 'no_travel', label: 'No Travel', className: 'bg-[#C084FC]' },
  { key: 'severe', label: 'Severe', className: 'bg-[#EF4444]' },
  { key: 'high', label: 'High', className: 'bg-[#F97316]' },
  { key: 'moderate', label: 'Moderate', className: 'bg-[#FBBF24]' },
  { key: 'low', label: 'Low', className: 'bg-[#10B981]' },
  { key: 'unavailable', label: 'Unavailable', className: 'bg-[#94A3B8]' },
]

function computeRouteTradeoff(route, fastestRoute) {
  if (!fastestRoute) return null
  if (route.route_id === fastestRoute.route_id) {
    const sevHigh = route.risk_miles.severe + route.risk_miles.high
    if (sevHigh === 0 && route.risk_miles.no_travel === 0) {
      return 'Fastest corridor · 0.0 mi High/Severe'
    }
    return 'Fastest corridor'
  }

  const dtMin = Math.round((route.total_seconds - fastestRoute.total_seconds) / 60)
  const timeDelta =
    dtMin > 0
      ? `+${formatDuration(dtMin * 60)} vs fastest`
      : dtMin < 0
        ? `${formatDuration(Math.abs(dtMin) * 60)} faster`
        : 'Same travel time'

  const fastRisky = fastestRoute.risk_miles.severe + fastestRoute.risk_miles.high + fastestRoute.risk_miles.no_travel
  const curRisky = route.risk_miles.severe + route.risk_miles.high + route.risk_miles.no_travel
  const avoided = fastRisky - curRisky

  if (avoided > 0.5) {
    return `${timeDelta} · avoids ${avoided.toFixed(1)} mi High+ risk`
  }
  if (avoided < -0.5) {
    return `${timeDelta} · +${Math.abs(avoided).toFixed(1)} mi High+ risk`
  }
  return `${timeDelta} · similar hazard exposure`
}

function buildWeatherZones(route) {
  const cps = route?.checkpoints || []
  if (!cps.length) return []

  const zones = []
  let cur = {
    risk: cps[0].risk_level,
    startMile: cps[0].milepost,
    endMile: cps[0].milepost + (cps[0].segment_miles || 0),
    maxWind: cps[0].weather?.wind_mph ?? 0,
    maxRain: cps[0].weather?.rain_in_hr ?? 0,
    maxSnow: cps[0].weather?.snow_in_hr ?? 0,
  }

  for (let i = 1; i < cps.length; i += 1) {
    const cp = cps[i]
    const nextEnd = cp.milepost + (cp.segment_miles || 0)
    if (cp.risk_level === cur.risk) {
      cur.endMile = Math.max(cur.endMile, nextEnd)
      cur.maxWind = Math.max(cur.maxWind, cp.weather?.wind_mph ?? 0)
      cur.maxRain = Math.max(cur.maxRain, cp.weather?.rain_in_hr ?? 0)
      cur.maxSnow = Math.max(cur.maxSnow, cp.weather?.snow_in_hr ?? 0)
    } else {
      zones.push(cur)
      cur = {
        risk: cp.risk_level,
        startMile: cp.milepost,
        endMile: Math.max(cp.milepost, nextEnd),
        maxWind: cp.weather?.wind_mph ?? 0,
        maxRain: cp.weather?.rain_in_hr ?? 0,
        maxSnow: cp.weather?.snow_in_hr ?? 0,
      }
    }
  }
  zones.push(cur)
  return zones
}

function csvEscape(val) {
  const s = String(val ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

function downloadRouteCsv(route) {
  if (!route?.checkpoints?.length) return
  const headers = [
    'Checkpoint',
    'Milepost',
    'SegmentMiles',
    'ETA_Local',
    'ETA_UTC',
    'RiskLevel',
    'DominantFactor',
    'LoadRule',
    'Wind_mph',
    'Gusts_mph',
    'Rain_in_hr',
    'Snow_in_hr',
    'Temp_F',
    'Lat',
    'Lon',
  ]
  const rows = route.checkpoints.map((cp) => {
    const wx = cp.weather || {}
    const { local } = formatEta(cp.eta_utc)
    const label = cp.is_origin ? 'Origin' : cp.is_destination ? 'Destination' : `CP-${cp.index}`
    return [
      label,
      cp.milepost,
      cp.segment_miles,
      local,
      cp.eta_utc,
      cp.risk_level,
      cp.dominant_factor || '',
      cp.load_rule_applied || '',
      wx.wind_mph ?? '',
      wx.wind_gusts_mph ?? '',
      wx.rain_in_hr ?? '',
      wx.snow_in_hr ?? '',
      wx.temperature_f ?? '',
      cp.lat,
      cp.lon,
    ]
      .map(csvEscape)
      .join(',')
  })
  const csv = [headers.join(','), ...rows].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${route.route_id || 'route'}-weather-briefing.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export default function RouteSummaryPanel({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onFocusCheckpoint,
  onShiftDeparture,
  isAnalyzing = false,
  theme = 'dark',
}) {
  const darkMap = theme !== 'light'
  const [speaking, setSpeaking] = useState(false)
  const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window

  const routes = useMemo(() => analysis?.routes || [], [analysis])
  const activeRoute = useMemo(
    () => routes.find((r) => r.route_id === selectedRouteId) || routes[0] || null,
    [routes, selectedRouteId],
  )
  const fastestRoute = useMemo(() => {
    if (!routes.length) return null
    return routes.reduce((best, r) => (r.total_seconds < best.total_seconds ? r : best), routes[0])
  }, [routes])

  const weatherZones = useMemo(() => buildWeatherZones(activeRoute), [activeRoute])

  useEffect(() => {
    return () => {
      if (speechSupported) window.speechSynthesis.cancel()
    }
  }, [speechSupported, selectedRouteId, analysis])

  if (!analysis) {
    return (
      <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
        Enter an origin, destination, departure time, and cargo weight to compare up to 3 routes
        with checkpoint ETAs and weather risk analysis.
      </div>
    )
  }

  const {
    recommendation,
    departure_window_advisor: windowAdvisor,
    route_notice: routeNotice,
    weather_notice: weatherNotice,
    request_params: reqParams,
  } = analysis

  const handleToggleSpeech = () => {
    if (!speechSupported || !activeRoute) return
    if (speaking) {
      window.speechSynthesis.cancel()
      setSpeaking(false)
      return
    }
    const zoneText = weatherZones
      .slice(0, 6)
      .map(
        (z) =>
          `Miles ${Math.round(z.startMile)} to ${Math.round(z.endMile)}: ${z.risk}, peak wind ${Math.round(z.maxWind)} miles per hour.`,
      )
      .join(' ')
    const script = `${activeRoute.name}, ${activeRoute.total_miles.toFixed(0)} miles, ${formatDuration(activeRoute.total_seconds)}. ${recommendation.reason} ${zoneText}`
    const utter = new SpeechSynthesisUtterance(script)
    utter.rate = 1.02
    utter.onend = () => setSpeaking(false)
    utter.onerror = () => setSpeaking(false)
    window.speechSynthesis.cancel()
    setSpeaking(true)
    window.speechSynthesis.speak(utter)
  }

  const bannerStyle =
    recommendation.eligibility_status === 'verified_safe'
      ? 'risk-badge-low'
      : recommendation.eligibility_status === 'partial_coverage_recommended'
        ? 'risk-badge-moderate'
        : recommendation.eligibility_status === 'insufficient_weather_coverage'
          ? 'risk-badge-high'
          : 'risk-badge-no-travel'

  const bannerAccent =
    recommendation.eligibility_status === 'verified_safe'
      ? 'text-[var(--text-safe)]'
      : recommendation.eligibility_status === 'partial_coverage_recommended'
        ? 'text-[var(--text-warn)]'
        : recommendation.eligibility_status === 'insufficient_weather_coverage'
          ? 'text-[var(--text-high)]'
          : 'text-[var(--text-purple)]'

  const BannerIcon =
    recommendation.eligibility_status === 'verified_safe'
      ? CheckCircle2
      : recommendation.eligibility_status === 'partial_coverage_recommended' ||
          recommendation.eligibility_status === 'insufficient_weather_coverage'
        ? AlertTriangle
        : AlertOctagon

  return (
    <div className="space-y-2.5">
      <div className={`rounded-xl border p-3 text-xs ${bannerStyle}`}>
        <div className="flex items-start gap-2">
          <BannerIcon className={`mt-0.5 h-4 w-4 shrink-0 ${bannerAccent}`} />
          <div className="space-y-1">
            <p className="font-semibold">
              {recommendation.has_verified_safe_route
                ? recommendation.is_fully_verified_safe
                  ? 'Recommended Truck Route'
                  : 'Recommended Route (Partial Weather Coverage)'
                : recommendation.eligibility_status === 'insufficient_weather_coverage'
                  ? 'INSUFFICIENT WEATHER COVERAGE'
                  : 'NO SAFE ROUTE AVAILABLE'}
            </p>
            <p className="leading-relaxed text-[var(--text-secondary)]">{recommendation.reason}</p>
            {Array.isArray(recommendation.explanation_bullets) &&
              recommendation.explanation_bullets.length > 0 && (
                <ul className="space-y-0.5 pl-3.5 text-[11px] leading-snug text-[var(--text-primary)] list-disc">
                  {recommendation.explanation_bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              )}
            {recommendation.warning && (
              <p className="risk-badge-moderate rounded-md border px-2 py-1 text-[11px] font-medium">
                {recommendation.warning}
              </p>
            )}
            {windowAdvisor && (
              <div className="pt-1">
                {windowAdvisor.has_better_window ? (
                  <div className="rounded-lg border border-[var(--glass-border)] bg-[var(--hud-subsurface)]/80 p-2 font-mono text-[10px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1 font-semibold text-[var(--text-warn)]">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Best Window: Wait +{windowAdvisor.shift_hours}h (
                          {formatEta(windowAdvisor.suggested_departure_utc).local})
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => onShiftDeparture?.(windowAdvisor.suggested_departure_utc)}
                        className="risk-badge-moderate shrink-0 rounded border px-2 py-0.5 text-[9px] font-bold uppercase transition hover:opacity-90 disabled:opacity-50"
                      >
                        Shift &amp; Re-run
                      </button>
                    </div>
                    <div className="mt-1.5 grid grid-cols-1 gap-1 text-[9.5px] text-[var(--text-secondary)]">
                      <div>
                        Current (+0h):{' '}
                        <span className="text-[var(--text-primary)]">
                          Risk {windowAdvisor.baseline_average_risk != null ? windowAdvisor.baseline_average_risk.toFixed(2) : 'N/A'} ·{' '}
                          {windowAdvisor.baseline_no_travel_miles} NoTrv ·{' '}
                          {windowAdvisor.baseline_severe_miles} Sev ·{' '}
                          {windowAdvisor.baseline_high_miles} High
                        </span>{' '}
                        ({windowAdvisor.baseline_eligible ? 'Eligible' : 'Ineligible'})
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>
                          Reduction:{' '}
                          <strong className="text-[var(--text-safe)]">
                            {windowAdvisor.hazard_reduction_miles?.no_travel > 0
                              ? `-${windowAdvisor.hazard_reduction_miles.no_travel} NoTrv `
                              : ''}
                            {windowAdvisor.hazard_reduction_miles?.severe > 0
                              ? `-${windowAdvisor.hazard_reduction_miles.severe} Sev `
                              : ''}
                            {windowAdvisor.hazard_reduction_miles?.high > 0
                              ? `-${windowAdvisor.hazard_reduction_miles.high} High`
                              : ''}
                            {!windowAdvisor.hazard_reduction_miles?.no_travel &&
                            !windowAdvisor.hazard_reduction_miles?.severe &&
                            !windowAdvisor.hazard_reduction_miles?.high
                              ? `Avg Risk ${windowAdvisor.baseline_average_risk?.toFixed(2)} -> ${windowAdvisor.suggested_average_risk?.toFixed(2)}`
                              : 'mi'}
                          </strong>
                        </span>
                        <span
                          className={`rounded border px-1 py-0.2 text-[9px] font-semibold ${
                            windowAdvisor.becomes_eligible
                              ? 'risk-badge-low'
                              : windowAdvisor.suggested_eligible
                                ? 'border-[var(--glass-border)] text-[var(--text-safe)]'
                                : 'risk-badge-high'
                          }`}
                        >
                          {windowAdvisor.becomes_eligible
                            ? 'Becomes Eligible'
                            : windowAdvisor.suggested_eligible
                              ? 'Eligible'
                              : 'Still Ineligible'}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-safe)]">
                    <Clock className="h-3 w-3 shrink-0" />
                    <span>{windowAdvisor.summary}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {(routeNotice || weatherNotice || reqParams) && (
        <div className="space-y-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]">
          {routeNotice && (
            <div className="flex items-start gap-1.5 text-[var(--text-secondary)]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              <span>{routeNotice}</span>
            </div>
          )}
          {weatherNotice && (
            <div className="flex items-start gap-1.5 text-[#D97706]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FBBF24]" />
              <span>{weatherNotice}</span>
            </div>
          )}
          {reqParams && (
            <div className="font-mono text-[10px] text-[var(--text-muted)]">
              {Number.isFinite(reqParams.gross_vehicle_weight_lb) &&
              Number.isFinite(reqParams.assumed_tare_weight_lb) ? (
                <>
                  GVW:{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {Math.round(reqParams.gross_vehicle_weight_lb).toLocaleString()} lb
                  </span>{' '}
                  ({Math.round(reqParams.load_weight_lb).toLocaleString()} lb cargo +{' '}
                  {Math.round(reqParams.assumed_tare_weight_lb).toLocaleString()} lb tare)
                </>
              ) : (
                <>
                  LOAD:{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {Math.round(reqParams.load_weight_lb).toLocaleString()} LB
                  </span>{' '}
                  · INTERVAL:{' '}
                  <span className="font-semibold text-[var(--accent-primary)]">
                    {reqParams.interval_miles} MI
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        {routes.map((route, routeIdx) => {
          const isSelected = route.route_id === selectedRouteId
          const styleMeta = getRouteStyleMeta(routeIdx, darkMap)
          const rm = route.risk_miles
          const totalMiles = Math.max(route.total_miles, 0.01)
          const endpoint = route.endpoint_hazards
          const destMeta = RISK_META[endpoint.destination_risk] || RISK_META.Unavailable
          const tradeoff = computeRouteTradeoff(route, fastestRoute)

          return (
            <button
              key={route.route_id}
              type="button"
              onClick={() => onSelectRoute(route.route_id)}
              style={isSelected ? { borderColor: styleMeta.line } : undefined}
              className={`w-full rounded-xl border p-3 text-left transition ${
                isSelected
                  ? 'bg-[var(--hud-card-active)] shadow-lg ring-1 ring-white/15'
                  : route.is_recommended
                    ? 'border-[var(--accent-primary)]/60 bg-[var(--hud-card-bg)] hover:border-[var(--accent-primary)] hover:bg-[var(--hud-card-active)]'
                    : 'border-[var(--glass-border)] bg-[var(--hud-card-bg)] hover:border-[var(--text-muted)] hover:bg-[var(--hud-card-active)]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/25"
                      style={{ backgroundColor: styleMeta.line }}
                      title="Map route line color"
                    />
                    <span className="text-[13px] font-bold text-[var(--text-primary)]">
                      {route.name}
                    </span>
                    {route.is_recommended && (
                      <span className="risk-badge-low inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold">
                        <CheckCircle2 className="h-3 w-3" />
                        {route.is_fully_verified_weather ? 'Recommended · Verified' : 'Recommended · Partial'}
                      </span>
                    )}
                    {!route.is_no_travel_free && (
                      <span className="risk-badge-no-travel rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold">
                        DO NOT TRAVEL
                      </span>
                    )}
                    {route.is_no_travel_free && !route.has_sufficient_coverage && (
                      <span className="risk-badge-moderate rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold">
                        LOW COVERAGE
                      </span>
                    )}
                  </div>
                  {tradeoff && routes.length > 1 && (
                    <div className="mt-1 flex items-center gap-1 text-[10px] text-[var(--accent-secondary)]">
                      <TrendingUp className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" />
                      <span>{tradeoff}</span>
                    </div>
                  )}
                </div>
                <span className="font-mono text-[11px] font-semibold text-[var(--text-muted)]">
                  #{route.rank}
                </span>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-4">
                <div className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1">
                  <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                    <Route className="h-3 w-3 text-[var(--accent-primary)]" /> Dist
                  </div>
                  <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                    {route.total_miles.toFixed(1)} mi
                  </div>
                </div>
                <div className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1">
                  <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                    <Clock className="h-3 w-3 text-[var(--accent-primary)]" /> Time
                  </div>
                  <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatDuration(route.total_seconds)}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1">
                  <div className="text-[10px] text-[var(--text-muted)]">Avg Risk</div>
                  <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                    {route.average_risk !== null ? route.average_risk.toFixed(2) : 'N/A'}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1">
                  <div className="text-[10px] text-[var(--text-muted)]">Coverage</div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      route.weather_coverage_pct < 100
                        ? 'text-[var(--text-warn)]'
                        : 'text-[var(--text-safe)]'
                    }`}
                  >
                    {route.weather_coverage_pct.toFixed(0)}%
                  </div>
                </div>
              </div>

              {/* Stacked proportional risk mileage bar */}
              <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[var(--hud-subsurface)] ring-1 ring-[var(--glass-border)]">
                {BAR_CATEGORIES.map((cat) => {
                  const miles = rm[cat.key] || 0
                  if (miles <= 0) return null
                  const pct = (miles / totalMiles) * 100
                  return (
                    <div
                      key={cat.key}
                      style={{ width: `${pct}%` }}
                      className={cat.className}
                      title={`${cat.label}: ${miles.toFixed(1)} mi`}
                    />
                  )
                })}
              </div>

              {/* Mileage breakdown */}
              <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                <span>No Travel: {rm.no_travel.toFixed(1)}</span>
                <span>Severe: {rm.severe.toFixed(1)}</span>
                <span>High: {rm.high.toFixed(1)}</span>
                <span>Moderate: {rm.moderate.toFixed(1)}</span>
                <span className="font-semibold text-[var(--text-primary)]">
                  Low: {rm.low.toFixed(1)}
                </span>
                <span className="text-[var(--text-muted)]">Unavail: {rm.unavailable.toFixed(1)}</span>
              </div>

              {/* Separate Endpoint Hazards */}
              <div className="mt-2 flex items-center justify-between rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1 text-[11px]">
                <span className="flex items-center gap-1 text-[var(--text-secondary)]">
                  <MapPin className="h-3 w-3 text-[var(--text-muted)]" />
                  Dest Endpoint (<span className="font-mono">0.0 mi</span>):
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${destMeta.bgClass}`}
                >
                  {endpoint.destination_risk}
                </span>
              </div>
            </button>
          )
        })}
      </div>

      {/* Grouped Corridor Weather Legs + Optional Voice Briefing */}
      {activeRoute && weatherZones.length > 0 && (
        <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Corridor Legs · {activeRoute.name.split('(')[0].trim()}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => downloadRouteCsv(activeRoute)}
                title="Download checkpoint weather briefing CSV"
                className="inline-flex items-center gap-1 rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:text-[var(--text-primary)]"
              >
                <Download className="h-3 w-3" />
                CSV
              </button>
              {speechSupported && (
                <button
                  type="button"
                  onClick={handleToggleSpeech}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold transition ${
                    speaking
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/20 text-[var(--accent-secondary)]'
                      : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/60 hover:text-[var(--text-primary)]'
                  }`}
                >
                  {speaking ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                  {speaking ? 'Stop' : 'Speak'}
                </button>
              )}
            </div>
          </div>
          <div className="space-y-1">
            {weatherZones.slice(0, 6).map((z, idx) => {
              const meta = RISK_META[z.risk] || RISK_META.Unavailable
              return (
                <div
                  key={`${z.startMile}-${idx}`}
                  className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]"
                >
                  <span className="flex items-center gap-1.5 font-mono">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    Mi {Math.round(z.startMile)}–{Math.round(z.endMile)}
                  </span>
                  <span className="truncate font-mono text-[var(--text-muted)]">
                    {z.risk} · {Math.round(z.maxWind)} mph
                    {z.maxSnow > 0
                      ? ` · ${z.maxSnow.toFixed(2)} in/hr snow`
                      : z.maxRain > 0
                        ? ` · ${z.maxRain.toFixed(2)} in/hr rain`
                        : ''}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Top Elevated Hazard Checkpoints for Selected Route */}
      {(() => {
        if (!activeRoute?.checkpoints?.length) return null

        const elevated = activeRoute.checkpoints
          .filter((cp) => (RISK_PRIORITY[cp.risk_level] || 0) > 0)
          .sort((a, b) => {
            const pDiff =
              (RISK_PRIORITY[b.risk_level] || 0) - (RISK_PRIORITY[a.risk_level] || 0)
            return pDiff !== 0 ? pDiff : a.milepost - b.milepost
          })
          .slice(0, 6)

        return (
          <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Hazard Checkpoints · {activeRoute.name.split('(')[0].trim()}
              </span>
              {elevated.length === 0 && (
                <span className="risk-badge-low rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold">
                  ALL CLEAR
                </span>
              )}
            </div>

            {elevated.length === 0 ? (
              <p className="text-[11px] text-[var(--text-secondary)]">
                All{' '}
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {activeRoute.checkpoints.length}
                </span>{' '}
                checkpoints along this route are Low risk.
              </p>
            ) : (
              <div className="space-y-1.5">
                {elevated.map((cp) => {
                  const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable
                  const { local } = formatEta(cp.eta_utc)
                  const wx = cp.weather || {}
                  const tag = cp.is_origin
                    ? 'Origin'
                    : cp.is_destination
                      ? 'Dest'
                      : `Mi ${cp.milepost.toFixed(0)}`

                  return (
                    <button
                      key={cp.index}
                      type="button"
                      onClick={() =>
                        onFocusCheckpoint && onFocusCheckpoint(activeRoute.route_id, cp.index)
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2.5 py-1.5 text-left text-[11px] transition hover:border-[var(--accent-primary)]/60 hover:bg-[var(--hud-pill-hover)]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-mono font-semibold text-[var(--text-primary)]">
                          <span>{tag}</span>
                          <span className="text-[var(--text-muted)]">·</span>
                          <span className="truncate font-normal text-[var(--text-secondary)]">
                            {local}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                          {cp.weather_status === 'available'
                            ? `W ${wx.wind_mph?.toFixed(0) ?? '—'} mph · R ${wx.rain_in_hr?.toFixed(2) ?? '0.00'} · S ${wx.snow_in_hr?.toFixed(2) ?? '0.00'} in/hr`
                            : cp.unavailable_reason || 'Weather unavailable'}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${meta.bgClass}`}
                      >
                        {cp.risk_level}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )
      })()}
    </div>
  )
}
