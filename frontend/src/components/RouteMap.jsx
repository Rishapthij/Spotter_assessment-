import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { LocateFixed, Maximize2, Minimize2, Minus, Moon, Plus, Sun } from 'lucide-react'
import { RISK_META, WEATHER_LAYERS, formatDuration, formatEta, getWeatherLayers } from '../utils/formatters'
import MapLegend from './MapLegend'

const DEFAULT_CENTER = [39.8283, -98.5795]
const DEFAULT_ZOOM = 4

function getFitBoundsOptions() {
  const isCompact = typeof window !== 'undefined' && window.innerWidth < 640
  return {
    paddingTopLeft: isCompact ? [28, 92] : [80, 98],
    paddingBottomRight: isCompact ? [28, 165] : [270, 160],
    maxZoom: 11,
  }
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

function buildRiskColoredSegments(coords, checkpoints) {
  if (!coords.length || !checkpoints?.length || checkpoints.length < 2) return []

  const cpIndices = []
  let searchStart = 0

  for (let c = 0; c < checkpoints.length; c += 1) {
    const cp = checkpoints[c]
    if (c === 0) {
      cpIndices.push(0)
      continue
    }
    if (c === checkpoints.length - 1) {
      cpIndices.push(coords.length - 1)
      continue
    }

    let bestIdx = searchStart
    let bestDist = Infinity
    for (let i = searchStart; i < coords.length; i += 1) {
      const dLat = coords[i][0] - cp.lat
      const dLon = coords[i][1] - cp.lon
      const dist = dLat * dLat + dLon * dLon
      if (dist <= bestDist) {
        bestDist = dist
        bestIdx = i
      } else if (dist > bestDist * 4 && i > bestIdx + 12) {
        break
      }
    }
    cpIndices.push(bestIdx)
    searchStart = bestIdx
  }

  const segments = []
  for (let c = 0; c < checkpoints.length - 1; c += 1) {
    const i0 = cpIndices[c]
    const i1 = cpIndices[c + 1]
    const cp = checkpoints[c]
    const nextCp = checkpoints[c + 1]
    const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable

    const slice = coords.slice(i0, i1 + 1)
    if (slice.length === 0) {
      slice.push([cp.lat, cp.lon], [nextCp.lat, nextCp.lon])
    } else if (slice.length === 1) {
      slice.push([nextCp.lat, nextCp.lon])
    }
    segments.push({ coords: slice, color: meta.color, isLow: cp.risk_level === 'Low' })
  }

  return segments
}

function computeBearingDeg(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180
  const phi2 = (lat2 * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const y = Math.sin(dLon) * Math.cos(phi2)
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function interpolateTruckPosition(route, hourOffset) {
  const cps = route?.checkpoints
  if (!cps?.length) return null
  const targetSec = Math.max(0, hourOffset * 3600)
  const last = cps[cps.length - 1]
  const totalSec = Math.max(last.cumulative_seconds || 1, 1)

  if (targetSec <= 0) {
    const next = cps[1] || cps[0]
    return {
      lat: cps[0].lat,
      lon: cps[0].lon,
      milepost: 0,
      progressPct: 0,
      windMph: cps[0].weather?.wind_mph ?? null,
      bearingDeg: computeBearingDeg(cps[0].lat, cps[0].lon, next.lat, next.lon),
      riskLevel: cps[0].risk_level,
      arrived: false,
    }
  }
  if (targetSec >= last.cumulative_seconds) {
    const prev = cps[Math.max(0, cps.length - 2)]
    return {
      lat: last.lat,
      lon: last.lon,
      milepost: last.milepost,
      progressPct: 100,
      windMph: last.weather?.wind_mph ?? null,
      bearingDeg: computeBearingDeg(prev.lat, prev.lon, last.lat, last.lon),
      riskLevel: last.risk_level,
      arrived: true,
    }
  }

  for (let i = 0; i < cps.length - 1; i += 1) {
    const a = cps[i]
    const b = cps[i + 1]
    if (targetSec <= b.cumulative_seconds) {
      const span = b.cumulative_seconds - a.cumulative_seconds
      const t = span > 0 ? Math.max(0, Math.min(1, (targetSec - a.cumulative_seconds) / span)) : 0
      const wA = a.weather?.wind_mph
      const wB = b.weather?.wind_mph
      const windMph =
        wA != null && wB != null ? wA + (wB - wA) * t : wA ?? wB ?? null
      return {
        lat: a.lat + (b.lat - a.lat) * t,
        lon: a.lon + (b.lon - a.lon) * t,
        milepost: a.milepost + (b.milepost - a.milepost) * t,
        progressPct: Math.round((targetSec / totalSec) * 100),
        windMph,
        bearingDeg: computeBearingDeg(a.lat, a.lon, b.lat, b.lon),
        riskLevel: a.risk_level,
        arrived: false,
      }
    }
  }
  return null
}

/**
 * Non-additive IDW corridor heatmap layer.
 */
class CorridorHeatmapLayer extends L.Layer {
  constructor(points = [], stops = WEATHER_LAYERS.risk.stops, options = {}) {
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
      const alpha = Math.round(Math.min(1, w * 1.3) * 225)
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

function buildCheckpointTooltipText(cp) {
  const tag = cp.is_origin
    ? 'Origin'
    : cp.is_destination
      ? 'Dest'
      : `Mi ${cp.milepost.toFixed(0)}`
  const wx = cp.weather || {}
  if (cp.weather_status !== 'available') {
    return `${tag} · ${cp.risk_level}`
  }
  const wind = wx.wind_mph != null ? `${wx.wind_mph.toFixed(0)} mph` : ''
  const precip =
    wx.snow_in_hr > 0
      ? ` · ${wx.snow_in_hr.toFixed(2)} in/hr snow`
      : wx.rain_in_hr > 0
        ? ` · ${wx.rain_in_hr.toFixed(2)} in/hr rain`
        : ''
  return `${tag} · ${cp.risk_level} · ${wind}${precip}`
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
    ? `<div class="risk-badge-no-travel" style="margin-top:6px;padding:4px 6px;border-radius:6px;border-width:1px;border-style:solid;font-size:11px;font-family:'JetBrains Mono',monospace;">${escapeHtml(cp.load_rule_applied)}</div>`
    : ''

  const unavailNote =
    cp.weather_status !== 'available' && cp.unavailable_reason
      ? `<div style="margin-top:6px;color:var(--text-muted);font-size:11px;">${escapeHtml(cp.unavailable_reason)}</div>`
      : ''

  return `
    <div style="min-width:230px;padding:10px 12px;font-family:'Inter',system-ui,sans-serif;color:var(--text-primary);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <span style="font-weight:700;font-size:12px;color:var(--text-primary);font-family:'JetBrains Mono',monospace;">${escapeHtml(tag)}</span>
        <span style="padding:2px 8px;border-radius:9999px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;background:${meta.color}24;color:${meta.color};border:1px solid ${meta.color}70;">
          ${escapeHtml(cp.risk_level)}
        </span>
      </div>
      <div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px;">
        <div>${escapeHtml(routeName)}</div>
        <div style="color:var(--accent-primary);margin-top:2px;font-family:'JetBrains Mono',monospace;">ETA: ${escapeHtml(local)}</div>
        <div style="font-size:10px;color:var(--text-muted);font-family:'JetBrains Mono',monospace;">${escapeHtml(utc)} (+${escapeHtml(formatDuration(cp.cumulative_seconds))})</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:11px;color:var(--text-primary);border-top:1px solid var(--glass-border);padding-top:6px;font-family:'JetBrains Mono',monospace;">
        <div><span style="color:var(--text-muted);">Wind</span> <strong>${escapeHtml(windText)}</strong></div>
        <div><span style="color:var(--text-muted);">Gusts</span> <strong>${escapeHtml(gustsText)}</strong></div>
        <div><span style="color:var(--text-muted);">Rain</span> <strong>${escapeHtml(rainText)}</strong></div>
        <div><span style="color:var(--text-muted);">Snow</span> <strong>${escapeHtml(snowText)}</strong></div>
        <div><span style="color:var(--text-muted);">Temp</span> <strong>${escapeHtml(tempText)}</strong></div>
        <div><span style="color:var(--text-muted);">Driver</span> <strong>${escapeHtml(cp.dominant_factor || '—')}</strong></div>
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
  hoveredCheckpointIndex,
  hourOffset,
  layerMode,
  heatmapVisible,
  theme = 'dark',
  onToggleTheme,
}) {
  const darkMap = theme !== 'light'
  const [isFullscreen, setIsFullscreen] = useState(false)
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const routesLayerRef = useRef(null)
  const checkpointsLayerRef = useRef(null)
  const endpointsLayerRef = useRef(null)
  const truckLayerRef = useRef(null)
  const hoverLayerRef = useRef(null)
  const heatLayerRef = useRef(null)
  const checkpointMarkersRef = useRef(new Map())
  const allBoundsRef = useRef(null)
  const lastFittedAnalysisRef = useRef(null)
  const lastFittedRouteIdRef = useRef(null)

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  const handleFitRoutes = useCallback(() => {
    if (mapRef.current && allBoundsRef.current) {
      mapRef.current.fitBounds(allBoundsRef.current, getFitBoundsOptions())
    }
  }, [])

  const handleToggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch {
      // Ignore fullscreen denial in restricted environments
    }
  }, [])

  const handleZoomIn = useCallback(() => {
    if (mapRef.current) mapRef.current.zoomIn()
  }, [])

  const handleZoomOut = useCallback(() => {
    if (mapRef.current) mapRef.current.zoomOut()
  }, [])

  const selectedRoute = useMemo(() => {
    if (!analysis?.routes?.length) return null
    return analysis.routes.find((r) => r.route_id === selectedRouteId) || analysis.routes[0]
  }, [analysis, selectedRouteId])

  const activeFrameStats = useMemo(() => {
    const heatmap = analysis?.heatmap
    if (!heatmap?.points?.length || !heatmap?.frames?.length) {
      return { points: [], hasActiveData: false, availablePointsCount: 0, totalPointsCount: 0 }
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
    return {
      points: pts,
      hasActiveData: pts.length > 0,
      availablePointsCount: frame?.available_points_count ?? 0,
      totalPointsCount: frame?.total_points_count ?? heatmap.points.length,
    }
  }, [analysis, hourOffset, layerMode])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined

    const map = L.map(containerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
      preferCanvas: true,
    })

    const heatmapPane = map.createPane('heatmapPane')
    heatmapPane.style.zIndex = '350'
    heatmapPane.style.opacity = '0.58'
    heatmapPane.style.pointerEvents = 'none'

    const routesPane = map.createPane('routesPane')
    routesPane.style.zIndex = '430'

    const checkpointsPane = map.createPane('checkpointsPane')
    checkpointsPane.style.zIndex = '460'

    const endpointsPane = map.createPane('endpointsPane')
    endpointsPane.style.zIndex = '480'

    const truckPane = map.createPane('truckPane')
    truckPane.style.zIndex = '490'

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map)

    routesLayerRef.current = L.layerGroup().addTo(map)
    checkpointsLayerRef.current = L.layerGroup().addTo(map)
    endpointsLayerRef.current = L.layerGroup().addTo(map)
    truckLayerRef.current = L.layerGroup().addTo(map)
    hoverLayerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ pan: false })
          })
        : null
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current)
    }

    return () => {
      if (resizeObserver) resizeObserver.disconnect()
      if (heatLayerRef.current) {
        heatLayerRef.current.remove()
        heatLayerRef.current = null
      }
      map.remove()
      mapRef.current = null
      routesLayerRef.current = null
      checkpointsLayerRef.current = null
      endpointsLayerRef.current = null
      truckLayerRef.current = null
      hoverLayerRef.current = null
    }
  }, [])

  // Render routes, checkpoints, and A/B pins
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
    let selectedBounds = null

    // Assign stable alternative indices (0 -> silver, 1+ -> violet)
    const altIndexById = new Map()
    let altCounter = 0
    for (const r of analysis.routes) {
      if (!r.is_recommended) {
        altIndexById.set(r.route_id, altCounter)
        altCounter += 1
      }
    }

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
      if (isSelected) {
        selectedBounds = L.latLngBounds(coords)
      }

      if (!isSelected) {
        if (route.is_recommended) {
          L.polyline(coords, {
            pane: 'routesPane',
            color: darkMap ? '#22D3EE' : '#0284C7',
            weight: 6.5,
            opacity: 0.08,
          }).addTo(routesLayer)

          L.polyline(coords, {
            pane: 'routesPane',
            color: darkMap ? '#080f1c' : '#0F172A',
            weight: 5.5,
            opacity: 0.78,
          }).addTo(routesLayer)

          const recLine = L.polyline(coords, {
            pane: 'routesPane',
            color: darkMap ? '#22D3EE' : '#0284C7',
            weight: 3.5,
            opacity: 0.92,
          })
          recLine.on('click', () => onSelectRoute(route.route_id))
          recLine.bindTooltip(
            `${route.name} (Recommended) · ${route.total_miles.toFixed(0)} mi · ${formatDuration(route.total_seconds)}`,
            { sticky: true },
          )
          recLine.addTo(routesLayer)
        } else {
          const altIdx = altIndexById.get(route.route_id) ?? 0
          const altColor =
            altIdx === 0
              ? darkMap
                ? '#CBD5E1'
                : '#475569'
              : darkMap
                ? '#A78BFA'
                : '#7C3AED'

          L.polyline(coords, {
            pane: 'routesPane',
            color: darkMap ? '#080f1c' : '#F8FAFC',
            weight: 5,
            opacity: darkMap ? 0.58 : 0.72,
          }).addTo(routesLayer)

          const line = L.polyline(coords, {
            pane: 'routesPane',
            color: altColor,
            weight: 3,
            opacity: 0.9,
            dashArray: '7 6',
          })
          line.on('click', () => onSelectRoute(route.route_id))
          line.bindTooltip(
            `${route.name} · ${route.total_miles.toFixed(0)} mi · ${formatDuration(route.total_seconds)}`,
            { sticky: true },
          )
          line.addTo(routesLayer)
        }

        const midPt = coords[Math.floor(coords.length * 0.5)]
        const shortName = route.name.split('(')[0].trim()
        const altIdx = altIndexById.get(route.route_id) ?? 0
        const pillBg = darkMap ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.92)'
        const pillBorder = route.is_recommended
          ? darkMap
            ? 'rgba(34,211,238,0.8)'
            : 'rgba(2,132,199,0.8)'
          : altIdx === 0
            ? darkMap
              ? 'rgba(203,213,225,0.45)'
              : 'rgba(71,85,105,0.45)'
            : darkMap
              ? 'rgba(167,139,250,0.55)'
              : 'rgba(124,58,237,0.5)'
        const pillText = route.is_recommended
          ? darkMap
            ? '#A5F3FC'
            : '#0369A1'
          : altIdx === 0
            ? darkMap
              ? '#E2E8F0'
              : '#1E293B'
            : darkMap
              ? '#DDD6FE'
              : '#6D28D9'
        const pillIcon = L.divIcon({
          className: 'spotter-alt-route-pill',
          html: `<div style="white-space:nowrap;padding:2px 8px;border-radius:9999px;background:${pillBg};color:${pillText};border:1px solid ${pillBorder};font-family:'JetBrains Mono',monospace;font-size:10px;font-weight:600;box-shadow:0 4px 12px rgba(2,6,23,0.28);cursor:pointer;">${escapeHtml(shortName)} · ${escapeHtml(formatDuration(route.total_seconds))}</div>`,
          iconSize: [0, 0],
        })
        L.marker(midPt, { pane: 'endpointsPane', icon: pillIcon })
          .on('click', () => onSelectRoute(route.route_id))
          .addTo(routesLayer)
      } else {
        const isRec = route.is_recommended
        const baseColor = isRec
          ? darkMap
            ? '#22D3EE'
            : '#0284C7'
          : darkMap
            ? '#67E8F9'
            : '#0EA5E9'

        L.polyline(coords, {
          pane: 'routesPane',
          color: darkMap ? '#38BDF8' : '#0284C7',
          weight: isRec ? 8 : 7.5,
          opacity: isRec ? 0.11 : 0.09,
        }).addTo(routesLayer)

        L.polyline(coords, {
          pane: 'routesPane',
          color: darkMap ? '#080f1c' : '#0F172A',
          weight: 6.5,
          opacity: 0.88,
        }).addTo(routesLayer)

        const riskSegments = buildRiskColoredSegments(coords, route.checkpoints)
        if (riskSegments.length > 0) {
          for (const seg of riskSegments) {
            const segColor = seg.isLow ? baseColor : seg.color
            L.polyline(seg.coords, {
              pane: 'routesPane',
              color: segColor,
              weight: 4,
              opacity: 0.98,
            }).addTo(routesLayer)
          }
        } else {
          L.polyline(coords, {
            pane: 'routesPane',
            color: baseColor,
            weight: 4,
            opacity: 1,
          }).addTo(routesLayer)
        }
      }
    }

    if (selectedRoute?.checkpoints?.length) {
      for (const cp of selectedRoute.checkpoints) {
        const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable
        const marker = L.circleMarker([cp.lat, cp.lon], {
          pane: 'checkpointsPane',
          radius: cp.is_origin || cp.is_destination ? 6.5 : 5,
          color: '#080f1c',
          weight: 2,
          fillColor: meta.color,
          fillOpacity: 1,
        })
        marker.bindTooltip(buildCheckpointTooltipText(cp), { direction: 'top', offset: [0, -6] })
        marker.bindPopup(buildCheckpointPopupHtml(cp, selectedRoute.name), {
          maxWidth: 295,
        })
        marker.addTo(checkpointsLayer)
        checkpointMarkersRef.current.set(cp.index, marker)
      }
    }

    if (analysis.origin) {
      const oIcon = L.divIcon({
        className: 'spotter-endpoint-pin',
        html: '<div style="width:26px;height:26px;border-radius:9999px;background:#10B981;color:#080f1c;font-family:\'JetBrains Mono\',monospace;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;border:2px solid #F8FAFC;box-shadow:0 0 12px rgba(16,185,129,0.55),0 3px 10px rgba(0,0,0,0.65);">A</div>',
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
        html: '<div style="width:26px;height:26px;border-radius:9999px;background:#F97316;color:#F8FAFC;font-family:\'JetBrains Mono\',monospace;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;border:2px solid #F8FAFC;box-shadow:0 0 12px rgba(249,115,22,0.5),0 3px 10px rgba(0,0,0,0.65);">B</div>',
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
      const opts = getFitBoundsOptions()
      if (lastFittedAnalysisRef.current !== analysis) {
        lastFittedAnalysisRef.current = analysis
        lastFittedRouteIdRef.current = selectedRoute?.route_id || null
        map.fitBounds(bounds, opts)
      } else if (
        selectedRoute?.route_id &&
        lastFittedRouteIdRef.current !== selectedRoute.route_id
      ) {
        lastFittedRouteIdRef.current = selectedRoute.route_id
        map.fitBounds(selectedBounds || bounds, opts)
      }
    }
  }, [analysis, selectedRoute, onSelectRoute, darkMap])

  // Render heading-aware 18-wheeler rig + risk beacon along the selected route
  useEffect(() => {
    const truckLayer = truckLayerRef.current
    if (!truckLayer) return
    truckLayer.clearLayers()

    if (!selectedRoute) return
    const pos = interpolateTruckPosition(selectedRoute, hourOffset)
    if (!pos) return

    const riskColor = (RISK_META[pos.riskLevel] || RISK_META.Low).color
    const cabColor = pos.arrived ? '#10B981' : '#FACC15'
    const rot = pos.bearingDeg.toFixed(1)

    const truckIcon = L.divIcon({
      className: 'spotter-truck-eta-pin',
      html: `<div style="position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;">
        <div style="position:absolute;inset:4px;border-radius:9999px;background:rgba(8,15,28,0.94);border:2px solid #F8FAFC;box-shadow:0 0 0 3px ${riskColor}66,0 6px 16px rgba(2,6,23,0.9);"></div>
        <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 32 32" style="position:relative;transform:rotate(${rot}deg);filter:drop-shadow(0 1px 3px rgba(0,0,0,0.9));">
          ${darkMap && !pos.arrived ? '<polygon points="12,5 20,5 25,-1 7,-1" fill="#FEF08A" fill-opacity="0.34"/>' : ''}
          <rect x="11.5" y="13" width="9" height="14.5" rx="2" fill="#F8FAFC" stroke="#080f1c" stroke-width="1.3"/>
          <line x1="16" y1="14.5" x2="16" y2="26" stroke="#CBD5E1" stroke-width="1"/>
          <rect x="12" y="5" width="8" height="7" rx="2.2" fill="${cabColor}" stroke="#080f1c" stroke-width="1.3"/>
          <rect x="13.2" y="6.2" width="5.6" height="2.4" rx="0.8" fill="#080f1c"/>
          <circle cx="13.5" cy="4.8" r="0.9" fill="#FEF9C3"/>
          <circle cx="18.5" cy="4.8" r="0.9" fill="#FEF9C3"/>
        </svg>
      </div>`,
      iconSize: [44, 44],
      iconAnchor: pos.arrived ? [-4, 22] : [22, 22],
    })

    const windLabel = pos.windMph != null ? ` · ${Math.round(pos.windMph)} mph wind` : ''
    const label = pos.arrived
      ? `Arrived at Destination (${pos.milepost.toFixed(0)} mi)`
      : `+${hourOffset}h Rig · Mi ${pos.milepost.toFixed(0)} (${pos.progressPct}%)${windLabel} · ${pos.riskLevel}`

    L.marker([pos.lat, pos.lon], {
      pane: 'truckPane',
      icon: truckIcon,
    })
      .bindTooltip(label, { direction: 'top', offset: [0, -14] })
      .addTo(truckLayer)
  }, [selectedRoute, hourOffset, darkMap])

  // Render synced crosshair reticle when hovering the WeatherProfileChart
  useEffect(() => {
    const hoverLayer = hoverLayerRef.current
    if (!hoverLayer) return
    hoverLayer.clearLayers()

    if (hoveredCheckpointIndex == null || !selectedRoute?.checkpoints?.length) return
    const cp = selectedRoute.checkpoints.find((c) => c.index === hoveredCheckpointIndex)
    if (!cp) return

    const reticleIcon = L.divIcon({
      className: 'spotter-profile-reticle',
      html: '<div style="width:24px;height:24px;border-radius:9999px;border:2px solid #A5F3FC;background:rgba(56,189,248,0.18);box-shadow:0 0 14px rgba(56,189,248,0.75);"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    })
    L.marker([cp.lat, cp.lon], {
      pane: 'truckPane',
      icon: reticleIcon,
      interactive: false,
    }).addTo(hoverLayer)
  }, [hoveredCheckpointIndex, selectedRoute])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !focusedCheckpoint) return
    const marker = checkpointMarkersRef.current.get(focusedCheckpoint.index)
    if (!marker) return
    const targetZoom = Math.max(map.getZoom(), 7)
    map.setView(marker.getLatLng(), targetZoom, { animate: true })
    marker.openPopup()
  }, [focusedCheckpoint, selectedRoute])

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

    const themeLayers = getWeatherLayers(theme)
    const { stops } = themeLayers[layerMode] || themeLayers.risk

    const heatmapPane = map.getPane('heatmapPane')
    if (heatmapPane) {
      heatmapPane.style.opacity = darkMap ? '0.58' : '0.52'
    }

    if (!heatLayerRef.current) {
      heatLayerRef.current = new CorridorHeatmapLayer(activeFrameStats.points, stops, {
        pane: 'heatmapPane',
      }).addTo(map)
    } else {
      heatLayerRef.current.setData(activeFrameStats.points, stops)
    }
  }, [analysis, activeFrameStats, layerMode, heatmapVisible, theme, darkMap])

  return (
    <div className={`relative h-full w-full ${darkMap ? 'leaflet-dark-tiles' : ''}`}>
      {/* Isolate Leaflet internal panes (z-200..800) inside z-0 so HUD panels always stay visible */}
      <div
        ref={containerRef}
        className="relative z-0 isolate h-full w-full bg-[var(--surface-base)]"
      />

      {/* Top-Right Atmospheric Glass HUD: Collapsible Dynamic Legend & Compact Map Toolbar */}
      <div className="pointer-events-none fixed right-3 top-3 z-[900] flex flex-col items-end gap-2">
        <MapLegend
          layerMode={layerMode}
          heatmapVisible={heatmapVisible}
          hasHeatmap={Boolean(analysis?.heatmap)}
          hasActiveHeatData={activeFrameStats.hasActiveData}
          availablePointsCount={activeFrameStats.availablePointsCount}
          totalPointsCount={activeFrameStats.totalPointsCount}
          routes={analysis?.routes}
          selectedRouteId={selectedRoute?.route_id}
          theme={theme}
        />

        {/* Sleek Glass Navigation Toolbar (Zoom, Reset View, Fullscreen, Dark/Light Theme) */}
        <div className="glass-panel pointer-events-auto flex flex-col overflow-hidden rounded-xl">
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Zoom in"
            title="Zoom in"
            className="flex h-8 w-8 items-center justify-center border-b border-[var(--glass-border)] text-[var(--text-primary)] transition hover:bg-[var(--hud-pill-hover)] hover:text-[var(--accent-primary)]"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Zoom out"
            title="Zoom out"
            className="flex h-8 w-8 items-center justify-center border-b border-[var(--glass-border)] text-[var(--text-primary)] transition hover:bg-[var(--hud-pill-hover)] hover:text-[var(--accent-primary)]"
          >
            <Minus className="h-4 w-4" />
          </button>
          {analysis?.routes?.length > 0 && (
            <button
              type="button"
              onClick={handleFitRoutes}
              aria-label="Reset map view to all routes"
              title="Reset map view (fit all routes)"
              className="flex h-8 w-8 items-center justify-center border-b border-[var(--glass-border)] text-[var(--text-primary)] transition hover:bg-[var(--hud-pill-hover)] hover:text-[var(--accent-primary)]"
            >
              <LocateFixed className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            className={`flex h-8 w-8 items-center justify-center border-b border-[var(--glass-border)] transition hover:bg-[var(--hud-pill-hover)] ${
              isFullscreen
                ? 'text-[var(--accent-primary)]'
                : 'text-[var(--text-primary)] hover:text-[var(--accent-primary)]'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={darkMap ? 'Switch to light theme' : 'Switch to dark theme'}
            title={
              darkMap
                ? 'Theme: Dark Atmospheric Glass (click for Light Frosted Glass)'
                : 'Theme: Light Frosted Glass (click for Dark Atmospheric Glass)'
            }
            className="flex h-8 w-8 items-center justify-center text-[var(--accent-primary)] transition hover:bg-[var(--hud-pill-hover)]"
          >
            {darkMap ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </div>
  )
}
