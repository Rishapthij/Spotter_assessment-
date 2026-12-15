import { useCallback, useEffect, useMemo, useRef } from 'react'
import L from 'leaflet'
import { Maximize2 } from 'lucide-react'
import { RISK_META, formatDuration, formatEta } from '../utils/formatters'

const DEFAULT_CENTER = [39.8283, -98.5795]
const DEFAULT_ZOOM = 4

const LAYER_CONFIG = {
  risk: {
    title: 'Combined Risk Heatmap',
    lowLabel: 'Low',
    midLabel: 'Mod / High',
    highLabel: 'Severe / No Travel',
    emptyLabel: 'No weather coverage at this hour',
    stops: [
      [0.15, [5, 150, 105]], // Emerald #059669
      [0.42, [234, 179, 8]], // Gold #eab308
      [0.68, [234, 88, 12]], // Orange #ea580c
      [0.9, [220, 38, 38]], // Crimson #dc2626
      [1.0, [126, 34, 206]], // Purple #7e22ce
    ],
    gradientCss:
      'linear-gradient(90deg, #059669 0%, #eab308 38%, #ea580c 65%, #dc2626 88%, #7e22ce 100%)',
  },
  wind: {
    title: 'Wind Speed Heatmap',
    lowLabel: 'Calm',
    midLabel: '25–35 mph',
    highLabel: '45+ mph',
    emptyLabel: 'No wind data at this hour',
    stops: [
      [0.0, [13, 148, 136]], // Deep Teal #0d9488
      [0.25, [6, 182, 212]], // Cyan #06b6d4
      [0.5, [245, 158, 11]], // Amber #f59e0b
      [0.75, [244, 63, 94]], // Coral Rose #f43f5e
      [1.0, [162, 28, 175]], // Magenta #a21caf
    ],
    gradientCss:
      'linear-gradient(90deg, #0d9488 0%, #06b6d4 25%, #f59e0b 50%, #f43f5e 75%, #a21caf 100%)',
  },
  rain: {
    title: 'Rainfall Rate Heatmap',
    lowLabel: 'Light',
    midLabel: '0.25 in/hr',
    highLabel: '0.50+ in/hr',
    emptyLabel: 'No rainfall (0.00 in/hr) at this hour',
    stops: [
      [0.0, [2, 132, 199]], // Azure #0284c7
      [0.25, [29, 78, 216]], // Cobalt #1d4ed8
      [0.55, [67, 56, 202]], // Indigo #4338ca
      [1.0, [126, 34, 206]], // Electric Violet #7e22ce
    ],
    gradientCss:
      'linear-gradient(90deg, #0284c7 0%, #1d4ed8 30%, #4338ca 60%, #7e22ce 100%)',
  },
  snow: {
    title: 'Snowfall Rate Heatmap',
    lowLabel: 'Light',
    midLabel: '1.0 in/hr',
    highLabel: '2.0+ in/hr',
    emptyLabel: 'No snowfall (0.00 in/hr) at this hour',
    stops: [
      [0.0, [99, 102, 241]], // Periwinkle #6366f1
      [0.35, [139, 92, 246]], // Violet #8b5cf6
      [0.7, [192, 38, 211]], // Orchid #c026d3
      [1.0, [190, 24, 93]], // Deep Rose #be185d
    ],
    gradientCss:
      'linear-gradient(90deg, #6366f1 0%, #8b5cf6 35%, #c026d3 70%, #be185d 100%)',
  },
}

function sampleColorRamp(stops, value) {
  const v = Math.max(0, Math.min(1, value))
  if (v <= stops[0][0]) return stops[0][1]
  for (let i = 1; i < stops.length; i += 1) {
    const [t1, c1] = stops[i]
    if (v <= t1) {
      const [t0, c0] = stops[i - 1]
      const f = t1 > t0 ? (v - t0) / (t1 - t0) : 0
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ]
    }
  }
  return stops[stops.length - 1][1]
}

function normalizeMetricValue(mode, rawVal) {
  if (rawVal === null || rawVal === undefined || !Number.isFinite(rawVal)) return null
  if (mode === 'risk') return Math.max(0.15, Math.min(1, rawVal))
  if (mode === 'wind') return Math.max(0, Math.min(1, rawVal / 55))
  if (mode === 'rain') {
    if (rawVal <= 0) return null
    return Math.max(0.08, Math.min(1, rawVal / 1.0))
  }
  if (mode === 'snow') {
    if (rawVal <= 0) return null
    return Math.max(0.08, Math.min(1, rawVal / 3.0))
  }
  return null
}

/**
 * Non-additive IDW corridor heatmap layer.
 * Uses weighted averaging instead of additive point summing so overlapping grid points
 * at low zoom never falsely saturate calm weather into severe red/magenta.
 */
class CorridorHeatmapLayer extends L.Layer {
  constructor(points = [], stops = LAYER_CONFIG.risk.stops, options = {}) {
    super(options)
    this._points = points
    this._stops = stops
    this._canvas = null
    this._offscreen = null
    this._frame = null
    this._zoom = 0
    this._pixelOrigin = L.point(0, 0)
  }

  setData(points, stops) {
    this._points = points
    if (stops) this._stops = stops
    this._requestRedraw()
    return this
  }

  getEvents() {
    return {
      moveend: this._reset,
      zoom: this._onZoom,
      zoomanim: this._animateZoom,
    }
  }

  onAdd() {
    if (!this._canvas) {
      const canvas = document.createElement('canvas')
      canvas.className = 'leaflet-heatmap-layer leaflet-layer leaflet-zoom-animated'
      this._canvas = canvas
      this._offscreen = document.createElement('canvas')
    }
    this.getPane().appendChild(this._canvas)
    this._reset()
  }

  onRemove() {
    if (this._frame) {
      cancelAnimationFrame(this._frame)
      this._frame = null
    }
    if (this._canvas) {
      this._canvas.remove()
    }
  }

  _requestRedraw() {
    if (!this._map || !this._canvas || this._frame) return
    this._frame = requestAnimationFrame(() => {
      this._frame = null
      this._redraw()
    })
  }

  _reset() {
    const map = this._map
    if (!map || !this._canvas) return
    const topLeft = map.containerPointToLayerPoint([0, 0])
    this._zoom = map.getZoom()
    this._pixelOrigin = map.getPixelOrigin().add(topLeft)
    L.DomUtil.setPosition(this._canvas, topLeft)

    const size = map.getSize()
    if (this._canvas.width !== size.x) this._canvas.width = size.x
    if (this._canvas.height !== size.y) this._canvas.height = size.y
    this._redraw()
  }

  _onZoom() {
    if (!this._map) return
    this._updateTransform(this._map.getZoom(), this._map.getPixelOrigin())
  }

  _animateZoom(e) {
    const map = this._map
    if (!map) return
    const center = map.getSize().divideBy(2)
    const offset = map
      .project(e.center, e.zoom)
      .subtract(center)
      .subtract(map.containerPointToLayerPoint([0, 0]))
    this._updateTransform(e.zoom, offset.round())
  }

  _updateTransform(zoom, origin) {
    if (!this._map || !this._canvas) return
    const scale = this._map.getZoomScale(zoom, this._zoom)
    const offset = this._pixelOrigin.multiplyBy(scale).subtract(origin)
    L.DomUtil.setTransform(this._canvas, offset, scale)
  }

  _redraw() {
    const map = this._map
    const canvas = this._canvas
    const offscreen = this._offscreen
    if (!map || !canvas || !offscreen) return

    const size = map.getSize()
    const ctx = canvas.getContext('2d')
    if (!ctx || size.x <= 0 || size.y <= 0) return
    ctx.clearRect(0, 0, size.x, size.y)

    if (!this._points.length) return

    const SCALE = 4
    const gw = Math.max(1, Math.ceil(size.x / SCALE))
    const gh = Math.max(1, Math.ceil(size.y / SCALE))

    if (offscreen.width !== gw) offscreen.width = gw
    if (offscreen.height !== gh) offscreen.height = gh

    // Derive corridor radius dynamically from map scale (~50 miles, clamped in px) for a smooth ribbon
    const c = map.getCenter()
    const pA = map.latLngToContainerPoint([c.lat, c.lng])
    const pB = map.latLngToContainerPoint([Math.min(84, c.lat + 1), c.lng])
    const pxPerMile = Math.abs(pB.y - pA.y) / 69.0
    const radiusPx = Math.max(28, Math.min(86, pxPerMile * 50))
    const rCells = Math.max(5, Math.ceil(radiusPx / SCALE))
    const r2 = rCells * rCells

    const totalCells = gw * gh
    const sumW = new Float32Array(totalCells)
    const sumVal = new Float32Array(totalCells)

    for (let i = 0; i < this._points.length; i += 1) {
      const [lat, lon, val] = this._points[i]
      const pt = map.latLngToContainerPoint([lat, lon])
      const cx = pt.x / SCALE
      const cy = pt.y / SCALE

      if (cx < -rCells || cy < -rCells || cx > gw + rCells || cy > gh + rCells) continue

      const x0 = Math.max(0, Math.floor(cx - rCells))
      const x1 = Math.min(gw - 1, Math.ceil(cx + rCells))
      const y0 = Math.max(0, Math.floor(cy - rCells))
      const y1 = Math.min(gh - 1, Math.ceil(cy + rCells))

      for (let gy = y0; gy <= y1; gy += 1) {
        const dy = gy - cy
        const dy2 = dy * dy
        const rowOffset = gy * gw
        for (let gx = x0; gx <= x1; gx += 1) {
          const dx = gx - cx
          const d2 = dx * dx + dy2
          if (d2 >= r2) continue
          const falloff = 1 - d2 / r2
          const w = falloff * falloff * falloff
          const idx = rowOffset + gx
          sumW[idx] += w
          sumVal[idx] += w * val
        }
      }
    }

    const offCtx = offscreen.getContext('2d')
    if (!offCtx) return
    const imgData = offCtx.createImageData(gw, gh)
    const data = imgData.data

    for (let idx = 0; idx < totalCells; idx += 1) {
      const w = sumW[idx]
      if (w <= 0.02) continue
      const interp = sumVal[idx] / w
      const [r, g, b] = sampleColorRamp(this._stops, interp)
      const alpha = Math.round(Math.min(1, w * 1.3) * 235)
      const p = idx * 4
      data[p] = r
      data[p + 1] = g
      data[p + 2] = b
      data[p + 3] = alpha
    }

    offCtx.putImageData(imgData, 0, 0)
    ctx.save()
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(offscreen, 0, 0, size.x, size.y)
    ctx.restore()
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function buildCheckpointPopupHtml(cp, routeName) {
  const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable
  const { local, utc } = formatEta(cp.eta_utc)
  const wx = cp.weather || {}
  const tag = cp.is_origin
    ? 'Origin'
    : cp.is_destination
      ? 'Destination'
      : `Mile ${cp.milepost.toFixed(1)}`

  const windText = wx.wind_mph != null ? `${wx.wind_mph.toFixed(1)} mph` : 'N/A'
  const gustsText = wx.wind_gusts_mph != null ? `${wx.wind_gusts_mph.toFixed(1)} mph` : 'N/A'
  const rainText = wx.rain_in_hr != null ? `${wx.rain_in_hr.toFixed(2)} in/hr` : 'N/A'
  const snowText = wx.snow_in_hr != null ? `${wx.snow_in_hr.toFixed(2)} in/hr` : 'N/A'
  const tempText = wx.temperature_f != null ? `${wx.temperature_f.toFixed(0)} °F` : 'N/A'

  const loadNote = cp.load_rule_applied
    ? `<div style="margin-top:6px;padding:4px 6px;border-radius:6px;background:rgba(168,85,247,0.18);border:1px solid rgba(168,85,247,0.4);color:#e9d5ff;font-size:11px;">${escapeHtml(cp.load_rule_applied)}</div>`
    : ''

  const unavailNote =
    cp.weather_status !== 'available' && cp.unavailable_reason
      ? `<div style="margin-top:6px;color:#94a3b8;font-size:11px;">${escapeHtml(cp.unavailable_reason)}</div>`
      : ''

  return `
    <div style="min-width:225px;padding:10px 12px;font-family:system-ui,-apple-system,sans-serif;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <span style="font-weight:700;font-size:12px;color:#f8fafc;">${escapeHtml(tag)}</span>
        <span style="padding:2px 8px;border-radius:9999px;font-size:10px;font-weight:700;background:${meta.color}26;color:${meta.color};border:1px solid ${meta.color}66;">
          ${escapeHtml(cp.risk_level)}
        </span>
      </div>
      <div style="font-size:11px;color:#94a3b8;margin-bottom:6px;">
        <div>${escapeHtml(routeName)}</div>
        <div style="color:#38bdf8;margin-top:2px;">ETA: ${escapeHtml(local)}</div>
        <div style="font-size:10px;">${escapeHtml(utc)} (+${escapeHtml(formatDuration(cp.cumulative_seconds))})</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:11px;color:#cbd5e1;border-top:1px solid #1e293b;padding-top:6px;">
        <div>Wind: <strong>${escapeHtml(windText)}</strong></div>
        <div>Gusts: <strong>${escapeHtml(gustsText)}</strong></div>
        <div>Rain: <strong>${escapeHtml(rainText)}</strong></div>
        <div>Snow: <strong>${escapeHtml(snowText)}</strong></div>
        <div>Temp: <strong>${escapeHtml(tempText)}</strong></div>
        <div>Driver: <strong>${escapeHtml(cp.dominant_factor || '—')}</strong></div>
      </div>
      ${loadNote}
      ${unavailNote}
    </div>
  `
}

export default function RouteMap({
  analysis,
  selectedRouteId,
  onSelectRoute,
  focusedCheckpoint,
  hourOffset,
  layerMode,
  heatmapVisible,
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const routesLayerRef = useRef(null)
  const checkpointsLayerRef = useRef(null)
  const endpointsLayerRef = useRef(null)
  const heatLayerRef = useRef(null)
  const checkpointMarkersRef = useRef(new Map())
  const allBoundsRef = useRef(null)
  const lastFittedAnalysisRef = useRef(null)

  const handleFitRoutes = useCallback(() => {
    if (mapRef.current && allBoundsRef.current) {
      mapRef.current.fitBounds(allBoundsRef.current, { padding: [48, 48], maxZoom: 11 })
    }
  }, [])

  const selectedRoute = useMemo(() => {
    if (!analysis?.routes?.length) return null
    return analysis.routes.find((r) => r.route_id === selectedRouteId) || analysis.routes[0]
  }, [analysis, selectedRouteId])

  const activeLayerMeta = LAYER_CONFIG[layerMode] || LAYER_CONFIG.risk

  const activeFrameStats = useMemo(() => {
    const heatmap = analysis?.heatmap
    if (!heatmap?.points?.length || !heatmap?.frames?.length) {
      return { points: [], hasActiveData: false }
    }
    const frame = heatmap.frames[hourOffset] || heatmap.frames[0]
    const values = frame?.metrics?.[layerMode] || []
    const pts = []

    for (let i = 0; i < heatmap.points.length; i += 1) {
      const [lon, lat] = heatmap.points[i]
      const val = normalizeMetricValue(layerMode, values[i])
      if (val !== null) {
        pts.push([lat, lon, val])
      }
    }
    return { points: pts, hasActiveData: pts.length > 0 }
  }, [analysis, hourOffset, layerMode])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined

    const map = L.map(containerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true,
      preferCanvas: true,
    })

    const heatmapPane = map.createPane('heatmapPane')
    heatmapPane.style.zIndex = '350'
    heatmapPane.style.opacity = '0.68'
    heatmapPane.style.pointerEvents = 'none'

    const routesPane = map.createPane('routesPane')
    routesPane.style.zIndex = '430'

    const checkpointsPane = map.createPane('checkpointsPane')
    checkpointsPane.style.zIndex = '460'

    const endpointsPane = map.createPane('endpointsPane')
    endpointsPane.style.zIndex = '480'

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map)

    routesLayerRef.current = L.layerGroup().addTo(map)
    checkpointsLayerRef.current = L.layerGroup().addTo(map)
    endpointsLayerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map

    return () => {
      if (heatLayerRef.current) {
        heatLayerRef.current.remove()
        heatLayerRef.current = null
      }
      map.remove()
      mapRef.current = null
      routesLayerRef.current = null
      checkpointsLayerRef.current = null
      endpointsLayerRef.current = null
    }
  }, [])

  // Render routes, checkpoints, and origin/destination markers
  useEffect(() => {
    const map = mapRef.current
    const routesLayer = routesLayerRef.current
    const checkpointsLayer = checkpointsLayerRef.current
    const endpointsLayer = endpointsLayerRef.current
    if (!map || !routesLayer || !checkpointsLayer || !endpointsLayer) return

    routesLayer.clearLayers()
    checkpointsLayer.clearLayers()
    endpointsLayer.clearLayers()
    checkpointMarkersRef.current.clear()
    allBoundsRef.current = null

    if (!analysis?.routes?.length) return

    const allBounds = []

    const ordered = [...analysis.routes].sort((a, b) => {
      const aSel = a.route_id === selectedRoute?.route_id ? 1 : 0
      const bSel = b.route_id === selectedRoute?.route_id ? 1 : 0
      return aSel - bSel
    })

    for (const route of ordered) {
      const coords = (route.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon])
      if (coords.length < 2) continue

      const isSelected = route.route_id === selectedRoute?.route_id
      for (const pt of coords) allBounds.push(pt)

      if (!isSelected) {
        L.polyline(coords, {
          pane: 'routesPane',
          color: '#0f172a',
          weight: 5,
          opacity: 0.4,
        }).addTo(routesLayer)

        const line = L.polyline(coords, {
          pane: 'routesPane',
          color: route.is_no_travel_free ? '#475569' : '#9333ea',
          weight: 3,
          opacity: 0.85,
          dashArray: '6 6',
        })
        line.on('click', () => onSelectRoute(route.route_id))
        line.bindTooltip(`${route.name} (${route.total_miles.toFixed(1)} mi)`, { sticky: true })
        line.addTo(routesLayer)
      } else {
        L.polyline(coords, {
          pane: 'routesPane',
          color: '#0f172a',
          weight: 8,
          opacity: 0.92,
        }).addTo(routesLayer)

        L.polyline(coords, {
          pane: 'routesPane',
          color: route.is_recommended ? '#38bdf8' : '#f8fafc',
          weight: 4.5,
          opacity: 1,
        }).addTo(routesLayer)
      }
    }

    if (selectedRoute?.checkpoints?.length) {
      for (const cp of selectedRoute.checkpoints) {
        const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable
        const marker = L.circleMarker([cp.lat, cp.lon], {
          pane: 'checkpointsPane',
          radius: cp.is_origin || cp.is_destination ? 7 : 5,
          color: '#0f172a',
          weight: 2,
          fillColor: meta.color,
          fillOpacity: 1,
        })
        marker.bindPopup(buildCheckpointPopupHtml(cp, selectedRoute.name), {
          maxWidth: 290,
        })
        marker.addTo(checkpointsLayer)
        checkpointMarkersRef.current.set(cp.index, marker)
      }
    }

    if (analysis.origin) {
      const oIcon = L.divIcon({
        className: 'spotter-endpoint-pin',
        html: '<div style="width:26px;height:26px;border-radius:9999px;background:#0284c7;color:#fff;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;border:2.5px solid #f8fafc;box-shadow:0 3px 10px rgba(0,0,0,0.65);">A</div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      })
      L.marker([analysis.origin.lat, analysis.origin.lon], {
        pane: 'endpointsPane',
        icon: oIcon,
      })
        .bindTooltip(`Origin: ${analysis.origin.display_name}`, { direction: 'top' })
        .addTo(endpointsLayer)
    }

    if (analysis.destination) {
      const dIcon = L.divIcon({
        className: 'spotter-endpoint-pin',
        html: '<div style="width:26px;height:26px;border-radius:9999px;background:#ea580c;color:#fff;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;border:2.5px solid #f8fafc;box-shadow:0 3px 10px rgba(0,0,0,0.65);">B</div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      })
      L.marker([analysis.destination.lat, analysis.destination.lon], {
        pane: 'endpointsPane',
        icon: dIcon,
      })
        .bindTooltip(`Destination: ${analysis.destination.display_name}`, { direction: 'top' })
        .addTo(endpointsLayer)
    }

    if (allBounds.length > 0) {
      const bounds = L.latLngBounds(allBounds)
      allBoundsRef.current = bounds
      if (lastFittedAnalysisRef.current !== analysis) {
        lastFittedAnalysisRef.current = analysis
        map.fitBounds(bounds, { padding: [48, 48], maxZoom: 11 })
      }
    }
  }, [analysis, selectedRoute, onSelectRoute])

  // Fly to and inspect a hazard checkpoint clicked from the sidebar
  useEffect(() => {
    const map = mapRef.current
    if (!map || !focusedCheckpoint) return
    const marker = checkpointMarkersRef.current.get(focusedCheckpoint.index)
    if (!marker) return
    const targetZoom = Math.max(map.getZoom(), 7)
    map.setView(marker.getLatLng(), targetZoom, { animate: true })
    marker.openPopup()
  }, [focusedCheckpoint, selectedRoute])

  // Render/update the 0-48h corridor heatmap layer without network calls
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    if (!heatmapVisible || !analysis?.heatmap?.points?.length) {
      if (heatLayerRef.current) {
        heatLayerRef.current.remove()
        heatLayerRef.current = null
      }
      return
    }

    const { stops } = LAYER_CONFIG[layerMode] || LAYER_CONFIG.risk

    if (!heatLayerRef.current) {
      heatLayerRef.current = new CorridorHeatmapLayer(activeFrameStats.points, stops, {
        pane: 'heatmapPane',
      }).addTo(map)
    } else {
      heatLayerRef.current.setData(activeFrameStats.points, stops)
    }
  }, [analysis, activeFrameStats, layerMode, heatmapVisible])

  return (
    <div className="relative z-0 h-full w-full">
      <div ref={containerRef} className="h-full w-full bg-slate-900" />

      {analysis?.routes?.length > 0 && (
        <button
          type="button"
          onClick={handleFitRoutes}
          title="Fit all routes to view"
          className="pointer-events-auto absolute left-3 top-[82px] z-[450] flex h-[30px] w-[30px] items-center justify-center rounded border border-slate-300/80 bg-white text-slate-700 shadow transition hover:bg-slate-100"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Checkpoint Risk & Active Heatmap Legend */}
      <div className="pointer-events-auto absolute right-3 top-3 z-[450] w-58 rounded-xl border border-slate-700/80 bg-slate-950/92 px-3 py-2.5 text-[11px] text-slate-200 shadow-2xl backdrop-blur-md">
        <div className="mb-1.5 font-semibold text-slate-300">Checkpoint Risk</div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          {Object.entries(RISK_META).map(([label, meta]) => (
            <div key={label} className="flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-slate-950"
                style={{ backgroundColor: meta.color }}
              />
              <span>{label}</span>
            </div>
          ))}
        </div>

        {analysis?.heatmap && heatmapVisible && (
          <div className="mt-2.5 border-t border-slate-800 pt-2">
            <div className="mb-1 font-semibold text-slate-300">{activeLayerMeta.title}</div>
            <div
              className="h-2.5 w-full rounded-full ring-1 ring-white/15"
              style={{ background: activeLayerMeta.gradientCss }}
            />
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
              <span>{activeLayerMeta.lowLabel}</span>
              <span>{activeLayerMeta.midLabel}</span>
              <span>{activeLayerMeta.highLabel}</span>
            </div>
            {!activeFrameStats.hasActiveData && (
              <div className="mt-1.5 rounded-md border border-slate-800 bg-slate-900/90 px-2 py-1 text-[10px] text-slate-300">
                {activeLayerMeta.emptyLabel}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
