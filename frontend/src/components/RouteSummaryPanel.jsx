import { AlertOctagon, AlertTriangle, CheckCircle2, Clock, Info, MapPin, Route } from 'lucide-react'
import { RISK_META, formatDuration, formatEta } from '../utils/formatters'

const RISK_PRIORITY = {
  'No Travel': 5,
  Severe: 4,
  High: 3,
  Moderate: 2,
  Unavailable: 1,
  Low: 0,
}

const BAR_CATEGORIES = [
  { key: 'no_travel', label: 'No Travel', className: 'bg-purple-500' },
  { key: 'severe', label: 'Severe', className: 'bg-red-500' },
  { key: 'high', label: 'High', className: 'bg-orange-500' },
  { key: 'moderate', label: 'Moderate', className: 'bg-amber-500' },
  { key: 'low', label: 'Low', className: 'bg-emerald-500' },
  { key: 'unavailable', label: 'Unavailable', className: 'bg-slate-500' },
]

export default function RouteSummaryPanel({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onFocusCheckpoint,
}) {
  if (!analysis) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-xs text-slate-400">
        Enter an origin, destination, departure time, and cargo weight to compare up to 3 truck-legal
        routes with checkpoint ETAs and weather risk analysis.
      </div>
    )
  }

  const {
    recommendation,
    routes,
    route_notice: routeNotice,
    weather_notice: weatherNotice,
    request_params: reqParams,
  } = analysis

  const bannerStyle =
    recommendation.eligibility_status === 'verified_safe'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
      : recommendation.eligibility_status === 'partial_coverage_recommended'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
        : recommendation.eligibility_status === 'insufficient_weather_coverage'
          ? 'border-amber-500/50 bg-amber-500/15 text-amber-100'
          : 'border-purple-500/50 bg-purple-500/15 text-purple-100'

  const BannerIcon =
    recommendation.eligibility_status === 'verified_safe'
      ? CheckCircle2
      : recommendation.eligibility_status === 'partial_coverage_recommended' ||
          recommendation.eligibility_status === 'insufficient_weather_coverage'
        ? AlertTriangle
        : AlertOctagon

  return (
    <div className="space-y-3">
      <div className={`rounded-xl border p-3 text-xs ${bannerStyle}`}>
        <div className="flex items-start gap-2">
          <BannerIcon className="mt-0.5 h-4 w-4 shrink-0" />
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
            <p className="leading-relaxed opacity-90">{recommendation.reason}</p>
            {recommendation.warning && (
              <p className="rounded-md bg-black/25 px-2 py-1 text-[11px] font-medium">
                {recommendation.warning}
              </p>
            )}
          </div>
        </div>
      </div>

      {routeNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{routeNotice}</span>
        </div>
      )}

      {weatherNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-2 text-[11px] text-slate-300">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span>{weatherNotice}</span>
        </div>
      )}

      {reqParams && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 text-[11px] text-slate-400">
          {Number.isFinite(reqParams.gross_vehicle_weight_lb) &&
          Number.isFinite(reqParams.assumed_tare_weight_lb) ? (
            <>
              Truck routing GVW:{' '}
              <span className="font-medium text-slate-200">
                {Math.round(reqParams.gross_vehicle_weight_lb).toLocaleString()} lb
              </span>{' '}
              ({Math.round(reqParams.load_weight_lb).toLocaleString()} lb cargo +{' '}
              {Math.round(reqParams.assumed_tare_weight_lb).toLocaleString()} lb assumed tare).
            </>
          ) : (
            <>
              Cargo load weight:{' '}
              <span className="font-medium text-slate-200">
                {Math.round(reqParams.load_weight_lb).toLocaleString()} lb
              </span>{' '}
              · Checkpoint interval:{' '}
              <span className="font-medium text-slate-200">{reqParams.interval_miles} mi</span>
            </>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        {routes.map((route) => {
          const isSelected = route.route_id === selectedRouteId
          const rm = route.risk_miles
          const totalMiles = Math.max(route.total_miles, 0.01)
          const endpoint = route.endpoint_hazards
          const destMeta = RISK_META[endpoint.destination_risk] || RISK_META.Unavailable

          return (
            <button
              key={route.route_id}
              type="button"
              onClick={() => onSelectRoute(route.route_id)}
              className={`w-full rounded-xl border p-3 text-left transition ${
                isSelected
                  ? 'border-sky-400 bg-slate-800/90 shadow-lg shadow-sky-950/50'
                  : 'border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-800/50'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-slate-100">{route.name}</span>
                    {route.is_recommended && (
                      <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        {route.is_fully_verified_weather ? 'Recommended · Verified' : 'Recommended · Partial'}
                      </span>
                    )}
                    {!route.is_no_travel_free && (
                      <span className="rounded-full border border-purple-400/50 bg-purple-500/25 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                        DO NOT TRAVEL
                      </span>
                    )}
                    {route.is_no_travel_free && !route.has_sufficient_coverage && (
                      <span className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                        LOW COVERAGE
                      </span>
                    )}
                  </div>
                </div>
                <span className="text-[11px] font-semibold text-slate-400">#{route.rank}</span>
              </div>

              <div className="mt-2 grid grid-cols-4 gap-1.5 text-[11px]">
                <div className="rounded-md bg-slate-950/60 px-2 py-1">
                  <div className="flex items-center gap-1 text-slate-400">
                    <Route className="h-3 w-3" /> Dist
                  </div>
                  <div className="font-semibold text-slate-100">{route.total_miles.toFixed(1)} mi</div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-2 py-1">
                  <div className="flex items-center gap-1 text-slate-400">
                    <Clock className="h-3 w-3" /> Time
                  </div>
                  <div className="font-semibold text-slate-100">{formatDuration(route.total_seconds)}</div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-2 py-1">
                  <div className="text-slate-400">Avg Risk</div>
                  <div className="font-semibold text-slate-100">
                    {route.average_risk !== null ? route.average_risk.toFixed(2) : 'N/A'}
                  </div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-2 py-1">
                  <div className="text-slate-400">Coverage</div>
                  <div
                    className={`font-semibold ${
                      route.weather_coverage_pct < 100 ? 'text-amber-300' : 'text-emerald-300'
                    }`}
                  >
                    {route.weather_coverage_pct.toFixed(0)}%
                  </div>
                </div>
              </div>

              {/* Stacked proportional risk mileage bar */}
              <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-slate-950">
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
              <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-[10px] text-slate-300">
                <span>No Travel: {rm.no_travel.toFixed(1)} mi</span>
                <span>Severe: {rm.severe.toFixed(1)} mi</span>
                <span>High: {rm.high.toFixed(1)} mi</span>
                <span>Moderate: {rm.moderate.toFixed(1)} mi</span>
                <span>Low: {rm.low.toFixed(1)} mi</span>
                <span className="text-slate-400">Unavail: {rm.unavailable.toFixed(1)} mi</span>
              </div>

              {/* Separate Endpoint Hazards */}
              <div className="mt-2 flex items-center justify-between rounded-md border border-slate-800/90 bg-slate-950/70 px-2 py-1 text-[10px]">
                <span className="flex items-center gap-1 text-slate-400">
                  <MapPin className="h-3 w-3 text-slate-500" />
                  Dest Endpoint (0.0 seg mi):
                </span>
                <span className={`rounded border px-1.5 py-0.5 font-semibold ${destMeta.bgClass}`}>
                  {endpoint.destination_risk}
                </span>
              </div>
            </button>
          )
        })}
      </div>

      {/* Top Elevated Hazard Checkpoints for Selected Route */}
      {(() => {
        const activeRoute =
          routes.find((r) => r.route_id === selectedRouteId) || routes[0]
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
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Hazard Checkpoints · {activeRoute.name}
              </span>
              {elevated.length === 0 && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  All Clear
                </span>
              )}
            </div>

            {elevated.length === 0 ? (
              <p className="text-[11px] text-slate-400">
                All {activeRoute.checkpoints.length} checkpoints along this route are Low risk.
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
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-950/70 px-2.5 py-1.5 text-left text-[11px] transition hover:border-sky-500/60 hover:bg-slate-800/70"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                          <span>{tag}</span>
                          <span className="text-slate-500">·</span>
                          <span className="truncate font-normal text-slate-400">{local}</span>
                        </div>
                        <div className="truncate text-[10px] text-slate-400">
                          {cp.weather_status === 'available'
                            ? `Wind ${wx.wind_mph?.toFixed(0) ?? '—'} mph · Rain ${wx.rain_in_hr?.toFixed(2) ?? '0.00'} · Snow ${wx.snow_in_hr?.toFixed(2) ?? '0.00'} in/hr`
                            : cp.unavailable_reason || 'Weather unavailable'}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.bgClass}`}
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
