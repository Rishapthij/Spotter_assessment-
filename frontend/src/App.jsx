import { useCallback, useRef, useState } from 'react'
import { Truck } from 'lucide-react'
import { analyzeRoutes } from './api/client'
import ForecastSlider from './components/ForecastSlider'
import RouteMap from './components/RouteMap'
import RouteSummaryPanel from './components/RouteSummaryPanel'
import TripPlannerForm from './components/TripPlannerForm'

export default function App() {
  const [analysis, setAnalysis] = useState(null)
  const [selectedRouteId, setSelectedRouteId] = useState(null)
  const [hourOffset, setHourOffset] = useState(0)
  const [layerMode, setLayerMode] = useState('risk')
  const [heatmapVisible, setHeatmapVisible] = useState(true)
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const [focusedCheckpoint, setFocusedCheckpoint] = useState(null)
  const abortRef = useRef(null)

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
  }, [])

  const handleFocusCheckpoint = useCallback((routeId, checkpointIndex) => {
    setSelectedRouteId(routeId)
    setFocusedCheckpoint({ routeId, index: checkpointIndex, nonce: Date.now() })
  }, [])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100 lg:flex-row">
      {/* Left Sidebar */}
      <aside className="custom-scrollbar flex w-full shrink-0 flex-col gap-4 overflow-y-auto border-b border-slate-800 bg-slate-950 p-4 lg:h-full lg:w-[410px] lg:border-b-0 lg:border-r">
        <header className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
              <Truck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-100">
                Spotter Weather Truck Router
              </h1>
              <p className="text-[11px] text-slate-400">
                Multi-route corridor · ETA weather risk · 48h heatmap
              </p>
            </div>
          </div>
        </header>

        <TripPlannerForm
          onSubmit={handleAnalyze}
          isLoading={isLoading}
          errorMessage={errorMessage}
        />

        <div className="border-t border-slate-800 pt-3">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Route Comparison
          </h2>
          <RouteSummaryPanel
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={handleSelectRoute}
            onFocusCheckpoint={handleFocusCheckpoint}
          />
        </div>
      </aside>

      {/* Main Map Viewport */}
      <main className="relative flex-1 bg-slate-900">
        <RouteMap
          analysis={analysis}
          selectedRouteId={selectedRouteId}
          onSelectRoute={handleSelectRoute}
          focusedCheckpoint={focusedCheckpoint}
          hourOffset={hourOffset}
          layerMode={layerMode}
          heatmapVisible={heatmapVisible}
        />

        {analysis?.heatmap && (
          <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 mx-auto max-w-3xl">
            <ForecastSlider
              heatmap={analysis.heatmap}
              hourOffset={hourOffset}
              onHourChange={setHourOffset}
              layerMode={layerMode}
              onLayerModeChange={setLayerMode}
              heatmapVisible={heatmapVisible}
              onToggleHeatmap={() => setHeatmapVisible((v) => !v)}
            />
          </div>
        )}
      </main>
    </div>
  )
}
