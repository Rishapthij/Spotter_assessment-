import { useState } from 'react'
import { ChevronDown, ChevronUp, Layers } from 'lucide-react'
import { CHECKPOINT_EXPLANATIONS, RISK_META, getWeatherLayers } from '../utils/formatters'

export default function MapLegend({
  layerMode,
  heatmapVisible,
  hasHeatmap,
  hasActiveHeatData,
  availablePointsCount,
  totalPointsCount,
  routes,
  selectedRouteId,
  theme = 'dark',
}) {
  const [expanded, setExpanded] = useState(false)
  const layers = getWeatherLayers(theme)
  const layer = layers[layerMode] || layers.risk

  const selectedRoute = routes?.find((r) => r.route_id === selectedRouteId) || routes?.[0] || null
  const isViewingSelectedAlt = Boolean(selectedRoute && !selectedRoute.is_recommended)
  const hasMultipleAlts = (routes?.filter((r) => !r.is_recommended).length || 0) > 1
  const noCoverageAtHour = hasHeatmap && totalPointsCount > 0 && availablePointsCount === 0

  return (
    <div className="glass-panel pointer-events-auto w-44 rounded-2xl text-[11px] text-[var(--text-primary)] sm:w-64">
      {/* Compact Header with Collapse/Expand Toggle */}
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-[var(--hud-pill-bg)]"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <span className="truncate font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-primary)]">
            Map Legend
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] text-[var(--accent-primary)]">
          {expanded ? 'Less' : 'Details'}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      <div className="custom-scrollbar max-h-[38vh] space-y-2.5 overflow-y-auto border-t border-[var(--glass-border)] px-3 py-2.5 sm:max-h-[48vh]">
        {/* 1. Dynamic Active Weather Layer Section */}
        <div>
          <div className="mb-1 flex items-center justify-between text-[10px]">
            <span className="font-semibold text-[var(--text-secondary)]">{layer.title}</span>
            {!heatmapVisible && hasHeatmap && (
              <span className="rounded bg-[var(--hud-pill-bg)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--text-muted)]">
                HIDDEN
              </span>
            )}
          </div>

          {layerMode === 'risk' ? (
            <div className="space-y-1">
              <div
                className="h-2 w-full rounded-full ring-1 ring-[var(--glass-border)]"
                style={{ background: layer.gradientCss }}
              />
              <div className="flex items-center justify-between font-mono text-[9px] text-[var(--text-muted)]">
                {layer.ticks.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
              <p className="text-[10px] text-[var(--text-muted)]">
                Worst of wind, rain &amp; snow (with load rules). Missing data is not shaded.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <div
                className="h-2 w-full rounded-full ring-1 ring-[var(--glass-border)]"
                style={{ background: layer.gradientCss }}
              />
              <div className="flex items-center justify-between font-mono text-[9px] text-[var(--text-muted)]">
                {layer.ticks.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
              {(layerMode === 'rain' || layerMode === 'snow') && (
                <p className="text-[10px] text-[var(--text-muted)]">
                  0.00 {layer.unit} is clear; missing data is not shaded.
                </p>
              )}
            </div>
          )}

          {hasHeatmap && heatmapVisible && !hasActiveHeatData && (
            <div className="mt-1.5 rounded-md border border-[var(--glass-border)] bg-[var(--hud-subsurface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
              {noCoverageAtHour
                ? 'Unavailable: no weather forecast coverage at this hour.'
                : layer.emptyLabel}
            </div>
          )}

          {expanded && (
            <div className="mt-2 space-y-1 border-t border-[var(--glass-border)] pt-1.5">
              {layer.ranges.map((item) => (
                <div key={item.label} className="flex items-start justify-between gap-2 text-[10px]">
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-[var(--text-primary)]">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    {item.label}
                  </span>
                  <span className="text-right text-[var(--text-muted)]">{item.range}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 2. Checkpoint Risk Section */}
        <div className="border-t border-[var(--glass-border)] pt-2">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Checkpoint Risk (ETA)
            </span>
          </div>

          {!expanded ? (
            <div className="grid grid-cols-2 gap-x-2 gap-y-1">
              {Object.entries(RISK_META).map(([label, meta]) => (
                <div
                  key={label}
                  title={CHECKPOINT_EXPLANATIONS[label]}
                  className="flex items-center gap-1.5"
                >
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/30"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span className="truncate text-[var(--text-primary)]">{label}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-1.5">
              {Object.entries(RISK_META).map(([label, meta]) => (
                <div key={label} className="flex items-start gap-2 text-[10px]">
                  <span
                    className="mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/30"
                    style={{ backgroundColor: meta.color }}
                  />
                  <div>
                    <span className="font-semibold text-[var(--text-primary)]">{label}: </span>
                    <span className="text-[var(--text-muted)]">{CHECKPOINT_EXPLANATIONS[label]}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 3. Route Identification Section */}
        <div className="border-t border-[var(--glass-border)] pt-2">
          <div className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Routes
          </div>
          <div className="space-y-1 text-[10px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-2">
              <span className="inline-block h-0.5 w-5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
              <span>Recommended route</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block w-5 shrink-0 border-t-2 border-dashed border-[var(--text-muted)]" />
              <span>Alternative route 1</span>
            </div>
            {(hasMultipleAlts || !routes?.length || expanded) && (
              <div className="flex items-center gap-2">
                <span className="inline-block w-5 shrink-0 border-t-2 border-dashed border-[#8B5CF6]" />
                <span>Additional alternative</span>
              </div>
            )}
            {(isViewingSelectedAlt || expanded) && (
              <div className="flex items-center gap-2">
                <span className="inline-block h-0.5 w-5 shrink-0 rounded-full bg-[var(--accent-primary)] shadow-[0_0_6px_var(--accent-primary)]" />
                <span className="text-[var(--accent-secondary)]">Selected alternative</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
