import { useCallback, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Pencil, Route, Truck, X } from 'lucide-react'
import { analyzeRoutes } from './api/client'
import ForecastSlider from './components/ForecastSlider'
import RouteMap from './components/RouteMap'
import RouteSummaryPanel from './components/RouteSummaryPanel'
import TripPlannerForm from './components/TripPlannerForm'
import WeatherProfileChart from './components/WeatherProfileChart'
import { formatDuration } from './utils/formatters'

export default function App() {
  const [analysis, setAnalysis] = useState(null)
  const [selectedRouteId, setSelectedRouteId] = useState(null)
  const [hourOffset, setHourOffset] = useState(0)
  const [layerMode, setLayerMode] = useState('risk')
  const [heatmapVisible, setHeatmapVisible] = useState(true)
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const [focusedCheckpoint, setFocusedCheckpoint] = useState(null)
  const [hoveredCheckpointIndex, setHoveredCheckpointIndex] = useState(null)
  const [tripEditorOpen, setTripEditorOpen] = useState(true)
  const [routesExpanded, setRoutesExpanded] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [theme, setTheme] = useState('dark')
  const abortRef = useRef(null)

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  }, [])

  const handleAnalyze = useCallback(async (payload) => {
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setIsLoading(true)
    setErrorMessage(null)

    try {
      const data = await analyzeRoutes(payload, controller.signal)
      setAnalysis(data)
      setHourOffset(0)
      setFocusedCheckpoint(null)
      setHoveredCheckpointIndex(null)
      setTripEditorOpen(false)
      setRoutesExpanded(false)
      const defaultSelected =
        data.recommendation?.recommended_route_id || data.routes?.[0]?.route_id || null
      setSelectedRouteId(defaultSelected)
    } catch (err) {
      if (err.name !== 'AbortError') {
        setErrorMessage(err.message || 'Unable to analyze routes.')
      }
    } finally {
      setIsLoading(false)
    }
  }, [])

  const handleSelectRoute = useCallback((routeId) => {
    setSelectedRouteId(routeId)
    setFocusedCheckpoint(null)
    setHoveredCheckpointIndex(null)
  }, [])

  const handleFocusCheckpoint = useCallback((routeId, checkpointIndex) => {
    setSelectedRouteId(routeId)
    setFocusedCheckpoint({ routeId, index: checkpointIndex, nonce: Date.now() })
  }, [])

  const activeRoute = useMemo(() => {
    if (!analysis?.routes?.length) return null
    return analysis.routes.find((r) => r.route_id === selectedRouteId) || analysis.routes[0]
  }, [analysis, selectedRouteId])

  const originShort = analysis?.origin?.display_name?.split(',')[0]
  const destShort = analysis?.destination?.display_name?.split(',')[0]

  const recStatusDot =
    analysis?.recommendation?.eligibility_status === 'verified_safe'
      ? 'bg-[#10B981]'
      : analysis?.recommendation?.eligibility_status === 'partial_coverage_recommended'
        ? 'bg-[#FBBF24]'
        : analysis?.recommendation?.eligibility_status === 'insufficient_weather_coverage'
          ? 'bg-[#F97316]'
          : 'bg-[#C084FC]'

  return (
    <div
      className={`relative h-screen w-screen overflow-hidden bg-[var(--surface-base)] text-[var(--text-primary)] ${
        theme === 'light' ? 'theme-light' : ''
      }`}
    >
      {/* 100vw x 100vh Full-Bleed Interactive Map */}
      <div className="fixed inset-0 z-0 h-screen w-screen">
        <RouteMap
          analysis={analysis}
          selectedRouteId={selectedRouteId}
          onSelectRoute={handleSelectRoute}
          focusedCheckpoint={focusedCheckpoint}
          hoveredCheckpointIndex={hoveredCheckpointIndex}
          hourOffset={hourOffset}
          layerMode={layerMode}
          heatmapVisible={heatmapVisible}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />
      </div>

      {/* Top-Left Compact Trip Information Pill & Collapsible Route Comparison HUD */}
      <div className="pointer-events-none fixed left-3 top-3 z-20 flex flex-col items-start gap-2">
        {/* Compact Trip Info Pill */}
        <div className="glass-panel pointer-events-auto flex w-[calc(100vw-208px)] max-w-[392px] items-center justify-between gap-2 rounded-2xl px-3 py-2 sm:w-[392px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]">
              <Truck className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-bold tracking-tight text-[var(--text-primary)]">
                {analysis ? `${originShort} → ${destShort}` : 'Spotter Weather Truck Router'}
              </div>
              <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                {analysis ? (
                  <>
                    {Math.round(analysis.request_params?.load_weight_lb || 0).toLocaleString()} lb ·
                    Every {analysis.request_params?.interval_miles} mi
                  </>
                ) : (
                  'Weather intelligence & route planner'
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setTripEditorOpen((open) => !open)
              setRoutesExpanded(false)
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:bg-[var(--accent-primary)]/15"
          >
            {tripEditorOpen ? (
              <>
                <X className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Close</span>
              </>
            ) : (
              <>
                <Pencil className="h-3 w-3" />
                <span>Edit Trip</span>
              </>
            )}
          </button>
        </div>

        {/* Collapsible Route Comparison Pill & Drawer */}
        {analysis && (
          <div className="pointer-events-auto">
            <button
              type="button"
              onClick={() => {
                setRoutesExpanded((exp) => !exp)
                setTripEditorOpen(false)
              }}
              aria-expanded={routesExpanded}
              className="glass-panel flex w-[calc(100vw-208px)] max-w-[392px] items-center justify-between gap-2 rounded-2xl px-3 py-2 text-left transition hover:border-[var(--accent-primary)]/50 sm:w-[392px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--hud-pill-bg)] text-[var(--accent-primary)]">
                  <Route className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${recStatusDot}`} />
                    <span>
                      {analysis.routes.length} Route{analysis.routes.length > 1 ? 's' : ''}
                    </span>
                    {activeRoute && (
                      <span className="truncate font-mono text-[11px] font-normal text-[var(--text-secondary)]">
                        · {activeRoute.name.split('(')[0].trim()}
                        {activeRoute.is_recommended ? ' ★' : ''}
                      </span>
                    )}
                  </div>
                  {activeRoute && (
                    <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                      {activeRoute.total_miles.toFixed(1)} mi ·{' '}
                      {formatDuration(activeRoute.total_seconds)} ·{' '}
                      {activeRoute.average_risk !== null
                        ? `Risk ${activeRoute.average_risk.toFixed(2)}`
                        : 'Risk N/A'}{' '}
                      · {activeRoute.weather_coverage_pct.toFixed(0)}%
                    </div>
                  )}
                </div>
              </div>
              <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] font-semibold text-[var(--accent-primary)]">
                {routesExpanded ? 'Collapse' : 'Routes'}
                {routesExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </span>
            </button>

            {routesExpanded && (
              <div className="glass-panel custom-scrollbar mt-2 max-h-[44dvh] w-[calc(100vw-24px)] overflow-y-auto overflow-x-hidden rounded-2xl p-3 sm:max-h-[calc(100dvh-268px)] sm:w-[392px]">
                <RouteSummaryPanel
                  analysis={analysis}
                  selectedRouteId={selectedRouteId}
                  onSelectRoute={handleSelectRoute}
                  onFocusCheckpoint={handleFocusCheckpoint}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Floating Glass Trip Planner Modal / Drawer (stays mounted to preserve inputs) */}
      <div
        className={`fixed inset-x-3 top-[68px] z-30 transition-all duration-150 sm:inset-x-auto sm:left-3 sm:w-[392px] ${
          tripEditorOpen
            ? 'pointer-events-auto translate-y-0 opacity-100'
            : 'pointer-events-none -translate-y-2 opacity-0'
        }`}
      >
        <div className="glass-panel-dark custom-scrollbar max-h-[calc(100vh-92px)] overflow-y-auto rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
            <div>
              <h1 className="text-xs font-bold uppercase tracking-wider text-[var(--text-primary)]">
                Spotter Weather Truck Router
              </h1>
              <p className="text-[11px] text-[var(--text-muted)]">
                Configure route, departure ETA &amp; cargo load
              </p>
            </div>
            {analysis && (
              <button
                type="button"
                onClick={() => setTripEditorOpen(false)}
                aria-label="Close trip planner"
                className="rounded-lg border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] p-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <TripPlannerForm
            onSubmit={handleAnalyze}
            isLoading={isLoading}
            errorMessage={errorMessage}
          />
        </div>
      </div>

      {/* Bottom-Center Atmospheric Smoked-Glass Cross-Section & Forecast Scrubber */}
      {analysis?.heatmap && (
        <div className="pointer-events-none fixed inset-x-3 bottom-3 z-20 flex flex-col gap-2 sm:inset-x-auto sm:left-1/2 sm:w-[min(780px,calc(100vw-88px))] sm:-translate-x-1/2">
          {profileOpen && activeRoute && (
            <WeatherProfileChart
              route={activeRoute}
              loadWeightLb={analysis.request_params?.load_weight_lb}
              hourOffset={hourOffset}
              hoveredCheckpointIndex={hoveredCheckpointIndex}
              onHoverCheckpoint={setHoveredCheckpointIndex}
              onSelectCheckpoint={handleFocusCheckpoint}
              onClose={() => {
                setProfileOpen(false)
                setHoveredCheckpointIndex(null)
              }}
            />
          )}
          <ForecastSlider
            heatmap={analysis.heatmap}
            hourOffset={hourOffset}
            onHourChange={setHourOffset}
            layerMode={layerMode}
            onLayerModeChange={setLayerMode}
            heatmapVisible={heatmapVisible}
            onToggleHeatmap={() => setHeatmapVisible((v) => !v)}
            profileOpen={profileOpen}
            theme={theme}
            onToggleProfile={() => {
              setProfileOpen((p) => {
                if (p) setHoveredCheckpointIndex(null)
                return !p
              })
            }}
          />
        </div>
      )}
    </div>
  )
}
