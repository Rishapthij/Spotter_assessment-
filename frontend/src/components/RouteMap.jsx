import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { LocateFixed, Maximize2, Minimize2, Minus, Moon, Plus, Radio, Sun, Wind, X } from 'lucide-react'
import { RISK_META, WEATHER_LAYERS, formatDuration, formatEta, getRouteStyleMeta, getWeatherLayers } from '../utils/formatters'
import MapLegend from './MapLegend'

const DEFAULT_CENTER = [22, 16]
const DEFAULT_ZOOM = 2.5
const MAPTILER_API_KEY = (import.meta.env.VITE_MAPTILER_API_KEY || '').trim()
const MAPTILER_ATTRIBUTION =
  '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener noreferrer">&copy; MapTiler</a> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap contributors</a>'

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  )
}

function getFitBoundsOptions() {
  const isCompact = typeof window !== 'undefined' && window.innerWidth < 640
  return {
    paddingTopLeft: isCompact ? [36, 98] : [96, 115],
    paddingBottomRight: isCompact ? [36, 170] : [305, 165],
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

function interpolateTruckPosition(route, journeySeconds) {
  const cps = route?.checkpoints
  if (!cps?.length) return null
  const targetSec = Math.max(0, Number(journeySeconds) || 0)
  const last = cps[cps.length - 1]
  const totalSec = Math.max(route?.total_seconds || last.cumulative_seconds || 1, 1)
  const totalMiles = Math.max(route?.total_miles || last.milepost || 0, 0)
  const progressFrac = Math.max(0, Math.min(1, targetSec / totalSec))
  const arrived = targetSec >= totalSec

  // Sample nearest checkpoint risk, wind & milepost along journey time
  let milepost = arrived ? last.milepost : 0
  let windMph = arrived ? (last.weather?.wind_mph ?? null) : (cps[0].weather?.wind_mph ?? null)
  let riskLevel = arrived ? last.risk_level : cps[0].risk_level

  if (!arrived && targetSec > 0) {
    for (let i = 0; i < cps.length - 1; i += 1) {
      const a = cps[i]
      const b = cps[i + 1]
      if (targetSec <= b.cumulative_seconds) {
        const span = b.cumulative_seconds - a.cumulative_seconds
        const t = span > 0 ? Math.max(0, Math.min(1, (targetSec - a.cumulative_seconds) / span)) : 0
        milepost = a.milepost + (b.milepost - a.milepost) * t
        const wA = a.weather?.wind_mph
        const wB = b.weather?.wind_mph
        windMph = wA != null && wB != null ? wA + (wB - wA) * t : wA ?? wB ?? null
        riskLevel = a.risk_level
        break
      }
    }
  }

  // Follow full OSRM route geometry strictly so truck position & heading hug road curves
  const rawCoords = route.geometry?.coordinates || []
  if (rawCoords.length >= 2) {
    const cumDists = [0]
    let totalGeomDist = 0
    for (let i = 1; i < rawCoords.length; i += 1) {
      const [lon1, lat1] = rawCoords[i - 1]
      const [lon2, lat2] = rawCoords[i]
      const cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180)
      const seg = Math.hypot((lon2 - lon1) * cosLat, lat2 - lat1)
      totalGeomDist += seg
      cumDists.push(totalGeomDist)
    }

    if (totalGeomDist > 0) {
      if (progressFrac <= 0) {
        const [lon1, lat1] = rawCoords[0]
        const [lon2, lat2] = rawCoords[1]
        return {
          lat: lat1,
          lon: lon1,
          milepost: 0,
          progressPct: 0,
          windMph,
          bearingDeg: computeBearingDeg(lat1, lon1, lat2, lon2),
          riskLevel,
          arrived: false,
        }
      }
      if (progressFrac >= 1) {
        const [lon1, lat1] = rawCoords[rawCoords.length - 2]
        const [lon2, lat2] = rawCoords[rawCoords.length - 1]
        return {
          lat: lat2,
          lon: lon2,
          milepost: totalMiles,
          progressPct: 100,
          windMph,
          bearingDeg: computeBearingDeg(lat1, lon1, lat2, lon2),
          riskLevel,
          arrived: true,
        }
      }

      const targetGeom = totalGeomDist * progressFrac
      for (let i = 1; i < cumDists.length; i += 1) {
        if (targetGeom <= cumDists[i]) {
          const segSpan = cumDists[i] - cumDists[i - 1]
          const segT = segSpan > 0 ? (targetGeom - cumDists[i - 1]) / segSpan : 0
          const [lon1, lat1] = rawCoords[i - 1]
          const [lon2, lat2] = rawCoords[i]
          return {
            lat: lat1 + (lat2 - lat1) * segT,
            lon: lon1 + (lon2 - lon1) * segT,
            milepost,
            progressPct: Math.round(progressFrac * 100),
            windMph,
            bearingDeg: computeBearingDeg(lat1, lon1, lat2, lon2),
            riskLevel,
            arrived: false,
          }
        }
      }
    }
  }

  // Fallback to checkpoints if geometry is unavailable
  const fallbackPt = arrived ? last : cps[0]
  return {
    lat: fallbackPt.lat,
    lon: fallbackPt.lon,
    milepost,
    progressPct: Math.round(progressFrac * 100),
    windMph,
    bearingDeg: 0,
    riskLevel,
    arrived,
  }
}

/**
 * Non-additive IDW corridor heatmap layer.
 */
class CorridorHeatmapLayer extends L.Layer {
  constructor(points = [], stops = WEATHER_LAYERS.risk.stops, options = {}) {
    super(options)
    this._points = points
    this._stops = stops
    this._attenuateLow = Boolean(options.attenuateLow)
    this._canvas = null
    this._offscreen = null
    this._frame = null
    this._zoom = 0
    this._pixelOrigin = L.point(0, 0)
  }

  setData(points, stops, attenuateLow = false) {
    this._points = points
    if (stops) this._stops = stops
    this._attenuateLow = Boolean(attenuateLow)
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
    const radiusPx = Math.max(46, Math.min(115, pxPerMile * 72))
    const rCells = Math.max(8, Math.ceil(radiusPx / SCALE))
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
          const w = falloff * falloff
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
      if (w <= 0.025) continue
      const interp = sumVal[idx] / w
      const [r, g, b] = sampleColorRamp(this._stops, interp)
      // In Combined Risk mode, keep Low risk whisper-soft while Moderate -> No Travel glow vividly
      const riskWeight = this._attenuateLow
        ? 0.28 + 0.72 * Math.min(1, Math.max(0, (interp - 0.16) / 0.3))
        : 1.0
      const alpha = Math.round(Math.min(1, w * 0.85) * 205 * riskWeight)
      const p = idx * 4
      data[p] = r
      data[p + 1] = g
      data[p + 2] = b
      data[p + 3] = alpha
    }

    offCtx.putImageData(imgData, 0, 0)
    ctx.save()
    ctx.imageSmoothingEnabled = true
    if ('filter' in ctx) {
      ctx.filter = 'blur(8px)'
    }
    ctx.drawImage(offscreen, 0, 0, size.x, size.y)
    ctx.restore()
  }
}

/**
 * Common, location-agnostic ambient layer: renders global drifting jet-stream streamlines
 * and flowing atmospheric wave contours across the viewport when idle, or a target-aware
 * Doppler radar + corridor scan beam while routes/weather are loading.
 */
class IdleAtmosphereLayer extends L.Layer {
  constructor(options = {}) {
    super(options)
    this._mode = 'idle'
    this._dark = true
    this._targetCorridor = null
    this._canvas = null
    this._raf = null
    this._paused = false
    this._particles = []
    this._lastTs = 0
  }

  setState(mode, dark, targetCorridor = null) {
    const modeChanged = this._mode !== mode
    this._mode = mode
    this._dark = dark
    this._targetCorridor = targetCorridor
    if (!this._map) return
    if (mode === 'off') {
      this._stopLoop()
      this._clearCanvas()
      return
    }
    if (modeChanged || !this._raf) {
      this._startLoop()
    }
  }

  getEvents() {
    return {
      movestart: this._onInteractStart,
      zoomstart: this._onInteractStart,
      moveend: this._onInteractEnd,
      zoomend: this._onInteractEnd,
    }
  }

  onAdd() {
    if (!this._canvas) {
      const canvas = document.createElement('canvas')
      canvas.className = 'leaflet-layer pointer-events-none'
      this._canvas = canvas
    }
    this.getPane().appendChild(this._canvas)
    this._syncCanvasSize()
    if (this._mode !== 'off') {
      this._startLoop()
    }
  }

  onRemove() {
    this._stopLoop()
    if (this._canvas) {
      this._canvas.remove()
      this._canvas = null
    }
  }

  _onInteractStart() {
    this._paused = true
    this._clearCanvas()
  }

  _onInteractEnd() {
    this._paused = false
    this._syncCanvasSize()
    if (this._mode !== 'off' && !this._raf) {
      this._startLoop()
    }
  }

  _syncCanvasSize() {
    const map = this._map
    const canvas = this._canvas
    if (!map || !canvas) return
    const topLeft = map.containerPointToLayerPoint([0, 0])
    L.DomUtil.setPosition(canvas, topLeft)
    const size = map.getSize()
    if (canvas.width !== size.x) canvas.width = size.x
    if (canvas.height !== size.y) canvas.height = size.y
    this._seedParticles(size.x, size.y)
  }

  _sampleWindVector(x, y, sec) {
    const map = this._map
    const lat = map ? map.containerPointToLatLng([x, y]).lat : 30
    const absLat = Math.abs(lat)

    let baseVx = 1.65
    let baseVy = 0.55 * Math.sin(x * 0.0048 + sec * 0.35 + lat * 0.05)
    if (absLat < 24) {
      baseVx = -1.2 - 0.22 * Math.cos(lat * 0.08)
      baseVy = (lat >= 0 ? 0.34 : -0.34) + 0.3 * Math.sin(x * 0.0055 - sec * 0.3)
    } else if (absLat > 62) {
      baseVx = -1.0
      baseVy = 0.32 * Math.cos(x * 0.005 + sec * 0.28)
    } else {
      const jetBoost = Math.exp(-Math.pow((absLat - 42) / 14, 2)) * 1.1
      baseVx = 1.45 + jetBoost
      baseVy = 0.72 * Math.sin(x * 0.0045 + y * 0.0038 + sec * 0.4)
    }
    return { vx: baseVx, vy: baseVy, speed: Math.hypot(baseVx, baseVy) }
  }

  _buildPreseededTrail(startX, startY, sec, steps = 22) {
    const trail = [{ x: startX, y: startY }]
    let cx = startX
    let cy = startY
    for (let s = 0; s < steps; s += 1) {
      const { vx, vy } = this._sampleWindVector(cx, cy, sec)
      cx += vx * 1.15
      cy += vy * 1.15
      trail.push({ x: cx, y: cy })
    }
    return { x: cx, y: cy, trail }
  }

  _seedParticles(w, h) {
    const count = 175
    const sec = performance.now() * 0.001
    const pts = []
    for (let i = 0; i < count; i += 1) {
      const sx = Math.random() * Math.max(w, 300)
      const sy = Math.random() * Math.max(h, 300)
      const initialSteps = Math.floor(6 + Math.random() * 18)
      const seeded = this._buildPreseededTrail(sx, sy, sec, initialSteps)
      pts.push({
        x: seeded.x,
        y: seeded.y,
        trail: seeded.trail,
        age: Math.random() * 95,
        maxAge: 95 + Math.random() * 65,
      })
    }
    this._particles = pts
  }

  _clearCanvas() {
    if (!this._canvas) return
    const ctx = this._canvas.getContext('2d')
    if (ctx) ctx.clearRect(0, 0, this._canvas.width, this._canvas.height)
  }

  _stopLoop() {
    if (this._raf) {
      cancelAnimationFrame(this._raf)
      this._raf = null
    }
  }

  _startLoop() {
    this._stopLoop()
    this._syncCanvasSize()
    if (prefersReducedMotion()) {
      this._drawFrame(performance.now(), 0.016)
      return
    }
    this._lastTs = performance.now()
    const tick = (now) => {
      this._raf = null
      if (!this._map || !this._canvas || this._mode === 'off') return
      const dt = Math.min(0.05, Math.max(0.008, (now - this._lastTs) / 1000))
      this._lastTs = now
      if (!this._paused) {
        this._drawFrame(now, dt)
      }
      this._raf = requestAnimationFrame(tick)
    }
    this._raf = requestAnimationFrame(tick)
  }

  _drawFrame(now, dt) {
    const map = this._map
    const canvas = this._canvas
    if (!map || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const w = canvas.width
    const h = canvas.height
    if (w <= 0 || h <= 0) return

    ctx.clearRect(0, 0, w, h)

    if (this._mode === 'loading') {
      const origin = this._targetCorridor?.origin
      const dest = this._targetCorridor?.destination
      const hasBoth = Boolean(origin && dest)
      const hasOne = Boolean(origin || dest)

      let cx = w * 0.5
      let cy = h * 0.5
      let pA = null
      let pB = null

      if (hasBoth) {
        pA = map.latLngToContainerPoint([origin.lat, origin.lon])
        pB = map.latLngToContainerPoint([dest.lat, dest.lon])
        cx = (pA.x + pB.x) * 0.5
        cy = (pA.y + pB.y) * 0.5
      } else if (hasOne) {
        const pt = origin || dest
        const p = map.latLngToContainerPoint([pt.lat, pt.lon])
        cx = p.x
        cy = p.y
      }

      const spanPx = pA && pB ? Math.hypot(pB.x - pA.x, pB.y - pA.y) : 0
      const maxR = Math.max(
        105,
        Math.min(Math.min(w, h) * 0.38, spanPx > 40 ? spanPx * 0.68 : Math.min(w, h) * 0.35),
      )
      const t = (now * 0.00085) % 1
      const accent = this._dark ? '56, 189, 248' : '2, 132, 199'
      const bright = this._dark ? '165, 243, 252' : '3, 105, 161'

      // Outer calibrated radar perimeter + degree ticks + crosshairs
      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, maxR, 0, Math.PI * 2)
      ctx.strokeStyle = `rgba(${accent}, ${this._dark ? 0.34 : 0.4})`
      ctx.lineWidth = 1.5
      ctx.stroke()

      for (let deg = 0; deg < 360; deg += 15) {
        const rad = (deg * Math.PI) / 180
        const inner = deg % 45 === 0 ? maxR - 9 : maxR - 4.5
        ctx.beginPath()
        ctx.moveTo(cx + Math.cos(rad) * inner, cy + Math.sin(rad) * inner)
        ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR)
        ctx.strokeStyle = `rgba(${bright}, ${deg % 45 === 0 ? 0.6 : 0.32})`
        ctx.lineWidth = deg % 45 === 0 ? 1.5 : 1
        ctx.stroke()
      }

      ctx.beginPath()
      ctx.moveTo(cx - maxR, cy)
      ctx.lineTo(cx + maxR, cy)
      ctx.moveTo(cx, cy - maxR)
      ctx.lineTo(cx, cy + maxR)
      ctx.strokeStyle = `rgba(${accent}, 0.16)`
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.restore()

      // Luminous expanding pulse rings
      for (let ring = 0; ring < 3; ring += 1) {
        const phase = (t + ring * 0.33) % 1
        const r = 14 + phase * maxR
        const alpha = (1 - phase) * (this._dark ? 0.68 : 0.58)
        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        ctx.strokeStyle = `rgba(${accent}, ${alpha.toFixed(3)})`
        ctx.lineWidth = 2.4
        ctx.stroke()
      }

      // Bright Doppler sweep wedge + laser leading edge
      const sweepAngle = (now * 0.0024) % (Math.PI * 2)
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(sweepAngle)
      const grad = ctx.createLinearGradient(0, 0, maxR, 0)
      grad.addColorStop(0, `rgba(${accent}, 0.48)`)
      grad.addColorStop(1, `rgba(${accent}, 0.04)`)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.arc(0, 0, maxR, -0.34, 0)
      ctx.closePath()
      ctx.fillStyle = grad
      ctx.fill()

      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(maxR, 0)
      ctx.strokeStyle = `rgba(${bright}, 0.9)`
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.restore()

      // Active corridor scan beam between chosen Origin and Destination
      if (pA && pB) {
        const mx = (pA.x + pB.x) * 0.5
        const my = (pA.y + pB.y) * 0.5 - spanPx * 0.14
        ctx.save()
        ctx.beginPath()
        ctx.setLineDash([6, 6])
        ctx.moveTo(pA.x, pA.y)
        ctx.quadraticCurveTo(mx, my, pB.x, pB.y)
        ctx.strokeStyle = `rgba(${bright}, 0.85)`
        ctx.lineWidth = 2.4
        ctx.stroke()

        const u = (now * 0.0012) % 1
        for (let tail = 4; tail >= 0; tail -= 1) {
          const tu = Math.max(0, u - tail * 0.025)
          const inv = 1 - tu
          const bx = inv * inv * pA.x + 2 * inv * tu * mx + tu * tu * pB.x
          const by = inv * inv * pA.y + 2 * inv * tu * my + tu * tu * pB.y
          ctx.setLineDash([])
          ctx.beginPath()
          ctx.arc(bx, by, tail === 0 ? 4.8 : 3.2 - tail * 0.45, 0, Math.PI * 2)
          ctx.fillStyle = `rgba(${bright}, ${(1 - tail * 0.18).toFixed(2)})`
          ctx.fill()
        }
        ctx.restore()
      }
      return
    }

    // Idle mode: silky Windy/Nullschool-style tapered jet-stream ribbons (no spiky arrowheads)
    const sec = now * 0.001
    ctx.save()

    const stepScale = dt * 54
    for (let i = 0; i < this._particles.length; i += 1) {
      const p = this._particles[i]
      const { vx, vy, speed } = this._sampleWindVector(p.x, p.y, sec)
      const nx = p.x + vx * stepScale
      const ny = p.y + vy * stepScale

      p.trail.push({ x: nx, y: ny })
      if (p.trail.length > 26) p.trail.shift()

      const lifeT = p.age / p.maxAge
      const lifeFade = Math.sin(Math.min(1, lifeT) * Math.PI)

      // Smooth cohesive atmospheric palette: Calm Teal -> Mid-Latitude Sky Cyan -> Jet-Stream Ice/Emerald
      let colorRgb
      if (speed > 2.25) {
        colorRgb = this._dark ? '165, 243, 252' : '14, 165, 233'
      } else if (speed > 1.55) {
        colorRgb = this._dark ? '56, 189, 248' : '2, 132, 199'
      } else {
        colorRgb = this._dark ? '45, 212, 191' : '13, 148, 136'
      }

      if (p.trail.length >= 2) {
        const len = p.trail.length - 1
        for (let s = 1; s < p.trail.length; s += 1) {
          const segFrac = s / len
          const segAlpha = lifeFade * segFrac * segFrac * (this._dark ? 0.85 : 0.72)
          if (segAlpha < 0.015) continue
          ctx.beginPath()
          ctx.moveTo(p.trail[s - 1].x, p.trail[s - 1].y)
          ctx.lineTo(p.trail[s].x, p.trail[s].y)
          ctx.strokeStyle = `rgba(${colorRgb}, ${segAlpha.toFixed(3)})`
          ctx.lineWidth = 0.45 + segFrac * 1.45
          ctx.lineCap = 'round'
          ctx.stroke()
        }

        // Soft glowing comet tip dot (communicates flow direction smoothly without spiky arrows)
        const head = p.trail[p.trail.length - 1]
        const tipAlpha = lifeFade * (this._dark ? 0.9 : 0.8)
        ctx.beginPath()
        ctx.arc(head.x, head.y, 1.35, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(${colorRgb}, ${tipAlpha.toFixed(3)})`
        ctx.fill()
      }

      p.x = nx
      p.y = ny
      p.age += dt * 22
      if (p.age >= p.maxAge || p.x > w + 36 || p.x < -36 || p.y < -36 || p.y > h + 36) {
        p.x = Math.random() * w
        p.y = Math.random() * h
        p.trail = [{ x: p.x, y: p.y }]
        p.age = 0
      }
    }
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

/**
 * Innovative Logistics Telemetry Node for Origin (Departure Hub) and Destination (Arrival Target).
 */
function buildDispatchEndpointIcon({ kind, displayName, darkMap = true, isPreview = false }) {
  const isOrigin = kind === 'origin'
  const accent = isOrigin ? '#10B981' : '#F97316'
  const glow = isOrigin ? 'rgba(16,185,129,0.52)' : 'rgba(249,115,22,0.52)'
  const shortCity = String(displayName || (isOrigin ? 'Origin' : 'Dest'))
    .split(',')[0]
    .trim()
  const tagText = `${isOrigin ? 'DEP' : 'ARR'} · ${shortCity}`
  const pillBg = darkMap ? 'rgba(8,15,28,0.9)' : 'rgba(255,255,255,0.95)'
  const pillText = darkMap ? '#F8FAFC' : '#0F172A'
  const coreBg = darkMap ? 'rgba(8,15,28,0.94)' : '#FFFFFF'
  const animClass = isPreview ? 'spotter-hub-ring' : ''
  const dropClass = isPreview ? '' : 'spotter-endpoint-drop'

  const glyphSvg = isOrigin
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1"/><path d="m12 15 5 6H7Z"/></svg>`
    : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>`

  const labelPos = isOrigin ? 'bottom:33px;' : 'top:33px;'

  return L.divIcon({
    className: isPreview ? 'spotter-preview-pin' : 'spotter-endpoint-pin',
    html: `<div class="${dropClass}" style="position:relative;width:30px;height:30px;display:flex;align-items:center;justify-content:center;">
      <span class="${animClass}" style="position:absolute;inset:-3px;border-radius:11px;border:1.5px solid ${accent};opacity:${isPreview ? '0.85' : '0.42'};background:${accent}18;"></span>
      <div style="position:relative;width:28px;height:28px;border-radius:9px;background:${coreBg};border:2px solid ${accent};box-shadow:0 0 14px ${glow},0 4px 12px rgba(2,6,23,0.45);display:flex;align-items:center;justify-content:center;">
        ${glyphSvg}
      </div>
      <div style="position:absolute;${labelPos}left:50%;transform:translateX(-50%);white-space:nowrap;max-width:128px;overflow:hidden;text-overflow:ellipsis;padding:2px 7px;border-radius:9999px;background:${pillBg};color:${pillText};border:1px solid ${accent}99;font-family:'JetBrains Mono',monospace;font-size:9.5px;font-weight:700;letter-spacing:0.02em;box-shadow:0 4px 10px rgba(2,6,23,0.32);pointer-events:none;">
        ${escapeHtml(tagText)}
      </div>
    </div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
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
  journeySeconds,
  layerMode,
  heatmapVisible,
  theme = 'dark',
  onToggleTheme,
  isLoading = false,
  pendingCorridor = null,
  previewOrigin = null,
  previewDestination = null,
  onCancelAnalyze,
}) {
  const darkMap = theme !== 'light'
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [zoomTier, setZoomTier] = useState('far')
  const [slowScanKey, setSlowScanKey] = useState(null)
  const scanKey = isLoading
    ? `${pendingCorridor?.originLabel || ''}:${pendingCorridor?.destLabel || ''}`
    : null
  const slowLoadingHint = Boolean(isLoading && slowScanKey === scanKey)

  useEffect(() => {
    if (!isLoading || !scanKey) return undefined
    const timer = setTimeout(() => setSlowScanKey(scanKey), 5500)
    return () => clearTimeout(timer)
  }, [isLoading, scanKey])
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const routesLayerRef = useRef(null)
  const checkpointsLayerRef = useRef(null)
  const endpointsLayerRef = useRef(null)
  const truckLayerRef = useRef(null)
  const hoverLayerRef = useRef(null)
  const ambientHubLayerRef = useRef(null)
  const heatLayerRef = useRef(null)
  const idleAtmosphereRef = useRef(null)
  const routeRevealRafRef = useRef(null)
  const checkpointMarkersRef = useRef(new Map())
  const allBoundsRef = useRef(null)
  const lastFittedAnalysisRef = useRef(null)
  const lastFittedRouteIdRef = useRef(null)
  const lastRevealedKeyRef = useRef(null)

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  const handleFitRoutes = useCallback(() => {
    if (mapRef.current && allBoundsRef.current) {
      mapRef.current.flyToBounds(allBoundsRef.current, {
        ...getFitBoundsOptions(),
        duration: prefersReducedMotion() ? 0 : 0.75,
        easeLinearity: 0.25,
      })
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
      zoomSnap: 0.25,
      minZoom: 2,
      worldCopyJump: true,
      zoomControl: false,
      preferCanvas: true,
    })

    const ambientPane = map.createPane('ambientPane')
    ambientPane.style.zIndex = '340'
    ambientPane.style.pointerEvents = 'none'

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

    if (MAPTILER_API_KEY) {
      L.tileLayer(
        `https://api.maptiler.com/maps/streets-v4/{z}/{x}/{y}.png?key=${encodeURIComponent(MAPTILER_API_KEY)}`,
        {
          tileSize: 512,
          zoomOffset: -1,
          minZoom: 1,
          maxZoom: 19,
          crossOrigin: true,
          attribution: MAPTILER_ATTRIBUTION,
        },
      ).addTo(map)
    } else {
      map.attributionControl?.addAttribution(MAPTILER_ATTRIBUTION)
      console.warn(
        '[RouteCast] Missing VITE_MAPTILER_API_KEY environment variable. Set VITE_MAPTILER_API_KEY to load MapTiler streets-v4 base tiles.',
      )
    }

    idleAtmosphereRef.current = new IdleAtmosphereLayer({ pane: 'ambientPane' }).addTo(map)
    ambientHubLayerRef.current = L.layerGroup().addTo(map)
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

    const handleZoomEnd = () => {
      const z = map.getZoom()
      const nextTier = z <= 5 ? 'far' : z <= 7 ? 'mid' : 'near'
      setZoomTier((prev) => (prev === nextTier ? prev : nextTier))
    }
    map.on('zoomend', handleZoomEnd)

    return () => {
      map.off('zoomend', handleZoomEnd)
      if (resizeObserver) resizeObserver.disconnect()
      if (routeRevealRafRef.current) {
        cancelAnimationFrame(routeRevealRafRef.current)
        routeRevealRafRef.current = null
      }
      if (idleAtmosphereRef.current) {
        idleAtmosphereRef.current.remove()
        idleAtmosphereRef.current = null
      }
      if (heatLayerRef.current) {
        heatLayerRef.current.remove()
        heatLayerRef.current = null
      }
      map.remove()
      mapRef.current = null
      ambientHubLayerRef.current = null
      routesLayerRef.current = null
      checkpointsLayerRef.current = null
      endpointsLayerRef.current = null
      truckLayerRef.current = null
      hoverLayerRef.current = null
    }
  }, [])

  // Global ambient atmosphere, target-locked Doppler scan, and live Origin/Destination preview
  useEffect(() => {
    const map = mapRef.current
    const ambient = idleAtmosphereRef.current
    const previewLayer = ambientHubLayerRef.current
    if (!map || !ambient || !previewLayer) return

    previewLayer.clearLayers()

    const activeOrigin = isLoading ? pendingCorridor?.originCoords || previewOrigin : previewOrigin
    const activeDest = isLoading ? pendingCorridor?.destCoords || previewDestination : previewDestination

    if (isLoading) {
      const scanTarget =
        activeOrigin || activeDest ? { origin: activeOrigin, destination: activeDest } : null
      ambient.setState('loading', darkMap, scanTarget)

      if (activeOrigin && activeDest) {
        const bounds = L.latLngBounds([
          [activeOrigin.lat, activeOrigin.lon],
          [activeDest.lat, activeDest.lon],
        ])
        map.flyToBounds(bounds, {
          ...getFitBoundsOptions(),
          duration: prefersReducedMotion() ? 0 : 0.75,
          easeLinearity: 0.25,
        })
      } else if (activeOrigin || activeDest) {
        const pt = activeOrigin || activeDest
        map.flyTo([pt.lat, pt.lon], Math.max(map.getZoom(), 5.5), {
          duration: prefersReducedMotion() ? 0 : 0.75,
        })
      }
    } else if (analysis?.routes?.length) {
      ambient.setState('off', darkMap)
      return
    } else {
      ambient.setState('idle', darkMap)
    }

    // Draw pulsing dispatch beacons (and dashed geodesic preview line) when picking locations before analysis
    if (activeOrigin) {
      L.marker([activeOrigin.lat, activeOrigin.lon], {
        pane: 'endpointsPane',
        icon: buildDispatchEndpointIcon({
          kind: 'origin',
          displayName: activeOrigin.display_name,
          darkMap,
          isPreview: true,
        }),
      })
        .bindTooltip(`Departure: ${activeOrigin.display_name}`, { direction: 'top' })
        .addTo(previewLayer)
    }

    if (activeDest) {
      L.marker([activeDest.lat, activeDest.lon], {
        pane: 'endpointsPane',
        icon: buildDispatchEndpointIcon({
          kind: 'destination',
          displayName: activeDest.display_name,
          darkMap,
          isPreview: true,
        }),
      })
        .bindTooltip(`Arrival: ${activeDest.display_name}`, { direction: 'top' })
        .addTo(previewLayer)
    }

    if (!isLoading && !analysis?.routes?.length) {
      if (activeOrigin && activeDest) {
        L.polyline(
          [
            [activeOrigin.lat, activeOrigin.lon],
            [activeDest.lat, activeDest.lon],
          ],
          {
            pane: 'routesPane',
            color: darkMap ? '#38BDF8' : '#0284C7',
            weight: 2,
            opacity: 0.55,
            dashArray: '6 6',
          },
        ).addTo(previewLayer)

        const bounds = L.latLngBounds([
          [activeOrigin.lat, activeOrigin.lon],
          [activeDest.lat, activeDest.lon],
        ])
        map.flyToBounds(bounds, {
          ...getFitBoundsOptions(),
          duration: prefersReducedMotion() ? 0 : 0.75,
          easeLinearity: 0.25,
        })
      } else if (activeOrigin || activeDest) {
        const pt = activeOrigin || activeDest
        map.flyTo([pt.lat, pt.lon], Math.max(map.getZoom(), 5.5), {
          duration: prefersReducedMotion() ? 0 : 0.75,
        })
      }
    }
  }, [analysis, isLoading, pendingCorridor, previewOrigin, previewDestination, darkMap])

  // Render routes, checkpoints, and A/B pins
  useEffect(() => {
    const map = mapRef.current
    const routesLayer = routesLayerRef.current
    const checkpointsLayer = checkpointsLayerRef.current
    const endpointsLayer = endpointsLayerRef.current
    if (!map || !routesLayer || !checkpointsLayer || !endpointsLayer) return

    if (routeRevealRafRef.current) {
      cancelAnimationFrame(routeRevealRafRef.current)
      routeRevealRafRef.current = null
    }

    routesLayer.clearLayers()
    checkpointsLayer.clearLayers()
    endpointsLayer.clearLayers()
    checkpointMarkersRef.current.clear()
    allBoundsRef.current = null

    if (!analysis?.routes?.length) return

    const revealKey = `${analysis.generated_at_utc || ''}:${selectedRoute?.route_id || ''}:${analysis.routes.length}`
    const shouldAnimateReveal =
      !prefersReducedMotion() && lastRevealedKeyRef.current !== revealKey
    lastRevealedKeyRef.current = revealKey

    const allBounds = []
    let selectedBounds = null
    let selectedCoords = null
    let selectedRiskSegments = []
    let selectedGlowLine = null
    let selectedUnderLine = null
    let selectedTraceLine = null
    let selectedBaseColor = '#22D3EE'

    // Assign stable per-corridor color indices (0 -> Cyan, 1 -> Silver, 2 -> Magenta-Orchid)
    const routeIndexById = new Map()
    analysis.routes.forEach((r, idx) => {
      routeIndexById.set(r.route_id, idx)
    })

    const ordered = [...analysis.routes].sort((a, b) => {
      const aSel = a.route_id === selectedRoute?.route_id ? 1 : 0
      const bSel = b.route_id === selectedRoute?.route_id ? 1 : 0
      return aSel - bSel
    })

    for (const route of ordered) {
      const coords = (route.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon])
      if (coords.length < 2) continue

      const routeIdx = routeIndexById.get(route.route_id) ?? 0
      const styleMeta = getRouteStyleMeta(routeIdx, darkMap)
      const isSelected = route.route_id === selectedRoute?.route_id
      for (const pt of coords) allBounds.push(pt)
      if (isSelected) {
        selectedBounds = L.latLngBounds(coords)
      }

      if (!isSelected) {
        if (route.is_recommended) {
          L.polyline(coords, {
            pane: 'routesPane',
            color: styleMeta.glow,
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
            color: styleMeta.line,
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
          L.polyline(coords, {
            pane: 'routesPane',
            color: darkMap ? '#080f1c' : '#F8FAFC',
            weight: 5,
            opacity: darkMap ? 0.65 : 0.76,
          }).addTo(routesLayer)

          const line = L.polyline(coords, {
            pane: 'routesPane',
            color: styleMeta.line,
            weight: 3.2,
            opacity: 0.92,
            dashArray: '7 6',
          })
          line.on('click', () => onSelectRoute(route.route_id))
          line.bindTooltip(
            `${route.name} · ${route.total_miles.toFixed(0)} mi · ${formatDuration(route.total_seconds)}`,
            { sticky: true },
          )
          line.addTo(routesLayer)
        }

        // Stagger pill placement along each corridor and offset perpendicular to the polyline
        const staggerFracs = [0.38, 0.56, 0.68]
        const anchorFrac = staggerFracs[routeIdx % staggerFracs.length]
        const anchorIdx = Math.max(1, Math.min(coords.length - 2, Math.floor(coords.length * anchorFrac)))
        const midPt = coords[anchorIdx]
        const pPrev = map.latLngToContainerPoint(coords[Math.max(0, anchorIdx - 2)])
        const pNext = map.latLngToContainerPoint(coords[Math.min(coords.length - 1, anchorIdx + 2)])
        const dx = pNext.x - pPrev.x
        const dy = pNext.y - pPrev.y
        const segLen = Math.hypot(dx, dy) || 1
        const sideSign = routeIdx % 2 === 0 ? -1 : 1
        const offX = Math.round((-dy / segLen) * 22 * sideSign)
        const offY = Math.round((dx / segLen) * 22 * sideSign)

        const shortName = route.name.split('(')[0].trim()
        const pillBg = darkMap ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.94)'
        const pillIcon = L.divIcon({
          className: 'spotter-alt-route-pill',
          html: `<div style="transform:translate(calc(-50% + ${offX}px),calc(-50% + ${offY}px));white-space:nowrap;padding:2px 8px;border-radius:9999px;background:${pillBg};backdrop-filter:blur(8px);color:${styleMeta.pillText};border:1px solid ${styleMeta.pillBorder};font-family:'JetBrains Mono',monospace;font-size:10px;font-weight:600;box-shadow:0 4px 14px rgba(2,6,23,0.4);cursor:pointer;">${escapeHtml(shortName)} · ${escapeHtml(formatDuration(route.total_seconds))}</div>`,
          iconSize: [0, 0],
        })
        L.marker(midPt, { pane: 'endpointsPane', icon: pillIcon })
          .on('click', () => onSelectRoute(route.route_id))
          .addTo(routesLayer)
      } else {
        const isRec = route.is_recommended
        const baseColor = styleMeta.line

        selectedCoords = coords
        selectedBaseColor = baseColor
        selectedRiskSegments = buildRiskColoredSegments(coords, route.checkpoints)

        const initialCoords = shouldAnimateReveal ? coords.slice(0, 2) : coords

        selectedGlowLine = L.polyline(initialCoords, {
          pane: 'routesPane',
          color: styleMeta.glow,
          weight: isRec ? 8.5 : 8,
          opacity: isRec ? 0.12 : 0.11,
        }).addTo(routesLayer)

        selectedUnderLine = L.polyline(initialCoords, {
          pane: 'routesPane',
          color: darkMap ? '#050b16' : '#0F172A',
          weight: 7.2,
          opacity: 0.94,
        }).addTo(routesLayer)

        if (shouldAnimateReveal) {
          selectedTraceLine = L.polyline(initialCoords, {
            pane: 'routesPane',
            color: baseColor,
            weight: 4,
            opacity: 0.98,
          }).addTo(routesLayer)
        } else if (selectedRiskSegments.length > 0) {
          for (const seg of selectedRiskSegments) {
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

    const addSelectedCheckpoints = () => {
      if (!selectedRoute?.checkpoints?.length) return
      for (const cp of selectedRoute.checkpoints) {
        const meta = RISK_META[cp.risk_level] || RISK_META.Unavailable
        if (cp.risk_level === 'Severe' || cp.risk_level === 'No Travel') {
          const pulseIcon = L.divIcon({
            className: 'spotter-hazard-beacon',
            html: `<div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;"><span class="spotter-hazard-ring" style="width:14px;height:14px;border-radius:9999px;border:2px solid ${meta.color};background:${meta.color}28;"></span></div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          })
          L.marker([cp.lat, cp.lon], {
            pane: 'checkpointsPane',
            icon: pulseIcon,
            interactive: false,
          }).addTo(checkpointsLayer)
        }

        const isEndpoint = cp.is_origin || cp.is_destination
        const isLow = cp.risk_level === 'Low'
        const lowRadius = zoomTier === 'far' ? 2.8 : zoomTier === 'mid' ? 3.4 : 4.0
        const hazardRadius = zoomTier === 'far' ? 4.6 : zoomTier === 'mid' ? 5.2 : 5.8
        const lowWeight = zoomTier === 'far' ? 1.2 : 1.5
        const marker = L.circleMarker([cp.lat, cp.lon], {
          pane: 'checkpointsPane',
          radius: isEndpoint ? 3 : isLow ? lowRadius : hazardRadius,
          color: darkMap ? '#F8FAFC' : '#0F172A',
          weight: isEndpoint ? 0 : isLow ? lowWeight : 2,
          opacity: isEndpoint ? 0 : 0.96,
          fillColor: meta.color,
          fillOpacity: isEndpoint ? 0 : 1,
        })
        marker.bindTooltip(buildCheckpointTooltipText(cp), { direction: 'top', offset: [0, -6] })
        marker.bindPopup(buildCheckpointPopupHtml(cp, selectedRoute.name), {
          maxWidth: 295,
        })
        marker.addTo(checkpointsLayer)
        checkpointMarkersRef.current.set(cp.index, marker)
      }
    }

    if (shouldAnimateReveal && selectedCoords && selectedTraceLine) {
      const startTs = performance.now()
      const durationMs = 540
      const stepReveal = (now) => {
        routeRevealRafRef.current = null
        const p = Math.min(1, (now - startTs) / durationMs)
        const eased = 1 - Math.pow(1 - p, 3)
        const count = Math.max(2, Math.round(eased * selectedCoords.length))
        const slice = selectedCoords.slice(0, count)
        selectedGlowLine?.setLatLngs(slice)
        selectedUnderLine?.setLatLngs(slice)
        selectedTraceLine?.setLatLngs(slice)

        if (p < 1) {
          routeRevealRafRef.current = requestAnimationFrame(stepReveal)
        } else {
          if (selectedRiskSegments.length > 0 && selectedTraceLine) {
            routesLayer.removeLayer(selectedTraceLine)
            for (const seg of selectedRiskSegments) {
              const segColor = seg.isLow ? selectedBaseColor : seg.color
              L.polyline(seg.coords, {
                pane: 'routesPane',
                color: segColor,
                weight: 4,
                opacity: 0.98,
              }).addTo(routesLayer)
            }
          }
          addSelectedCheckpoints()
        }
      }
      routeRevealRafRef.current = requestAnimationFrame(stepReveal)
    } else {
      addSelectedCheckpoints()
    }

    if (analysis.origin) {
      L.marker([analysis.origin.lat, analysis.origin.lon], {
        pane: 'endpointsPane',
        icon: buildDispatchEndpointIcon({
          kind: 'origin',
          displayName: analysis.origin.display_name,
          darkMap,
          isPreview: false,
        }),
      })
        .bindTooltip(`Departure: ${analysis.origin.display_name}`, { direction: 'top' })
        .addTo(endpointsLayer)
    }

    if (analysis.destination) {
      L.marker([analysis.destination.lat, analysis.destination.lon], {
        pane: 'endpointsPane',
        icon: buildDispatchEndpointIcon({
          kind: 'destination',
          displayName: analysis.destination.display_name,
          darkMap,
          isPreview: false,
        }),
      })
        .bindTooltip(`Arrival: ${analysis.destination.display_name}`, { direction: 'top' })
        .addTo(endpointsLayer)
    }

    if (allBounds.length > 0) {
      const bounds = L.latLngBounds(allBounds)
      allBoundsRef.current = bounds
      const opts = getFitBoundsOptions()
      const flyDur = prefersReducedMotion() ? 0 : 0.85
      if (lastFittedAnalysisRef.current !== analysis) {
        lastFittedAnalysisRef.current = analysis
        lastFittedRouteIdRef.current = selectedRoute?.route_id || null
        map.flyToBounds(bounds, { ...opts, duration: flyDur, easeLinearity: 0.25 })
      } else if (
        selectedRoute?.route_id &&
        lastFittedRouteIdRef.current !== selectedRoute.route_id
      ) {
        lastFittedRouteIdRef.current = selectedRoute.route_id
        map.flyToBounds(selectedBounds || bounds, {
          ...opts,
          duration: prefersReducedMotion() ? 0 : 0.7,
          easeLinearity: 0.25,
        })
      }
    }

    return () => {
      if (routeRevealRafRef.current) {
        cancelAnimationFrame(routeRevealRafRef.current)
        routeRevealRafRef.current = null
      }
    }
  }, [analysis, selectedRoute, onSelectRoute, darkMap, zoomTier])

  // Render heading-aware 18-wheeler rig along full route geometry using Journey Progress
  useEffect(() => {
    const truckLayer = truckLayerRef.current
    if (!truckLayer) return
    truckLayer.clearLayers()

    if (!selectedRoute) return
    const effectiveJourneySec = journeySeconds ?? hourOffset * 3600
    const pos = interpolateTruckPosition(selectedRoute, effectiveJourneySec)
    if (!pos) return

    const riskColor = (RISK_META[pos.riskLevel] || RISK_META.Low).color
    const cabColor = pos.arrived ? '#10B981' : '#FACC15'
    const rot = pos.bearingDeg.toFixed(1)
    const isHazardousRig =
      !pos.arrived &&
      (pos.riskLevel === 'High' || pos.riskLevel === 'Severe' || pos.riskLevel === 'No Travel')

    const truckIcon = L.divIcon({
      className: 'spotter-truck-eta-pin',
      html: `<div style="position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;">
        ${
          isHazardousRig
            ? `<div class="spotter-hazard-ring" style="position:absolute;inset:4px;border-radius:9999px;border:2px solid ${riskColor};background:${riskColor}22;"></div>`
            : ''
        }
        <div style="position:absolute;inset:4px;border-radius:9999px;background:rgba(8,15,28,0.94);border:2px solid #F8FAFC;box-shadow:0 0 0 3px ${riskColor}66,0 6px 16px rgba(2,6,23,0.9);"></div>
        <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 32 32" style="position:relative;transform:rotate(${rot}deg);filter:drop-shadow(0 1px 3px rgba(0,0,0,0.9));">
          ${!pos.arrived ? `<polygon points="12,5 20,5 25,-2 7,-2" fill="#FEF08A" fill-opacity="${darkMap ? '0.38' : '0.24'}"/>` : ''}
          <rect x="11.5" y="13" width="9" height="14.5" rx="2" fill="#F8FAFC" stroke="#080f1c" stroke-width="1.3"/>
          <line x1="16" y1="14.5" x2="16" y2="26" stroke="#CBD5E1" stroke-width="1"/>
          <rect x="12" y="5" width="8" height="7" rx="2.2" fill="${cabColor}" stroke="#080f1c" stroke-width="1.3"/>
          <rect x="13.2" y="6.2" width="5.6" height="2.4" rx="0.8" fill="#080f1c"/>
          <circle cx="13.5" cy="4.8" r="0.9" fill="#FEF9C3"/>
          <circle cx="18.5" cy="4.8" r="0.9" fill="#FEF9C3"/>
        </svg>
      </div>`,
      iconSize: [44, 44],
      iconAnchor: pos.arrived ? [-4, 22] : pos.progressPct === 0 ? [22, -6] : [22, 22],
    })

    const windLabel = pos.windMph != null ? ` · ${Math.round(pos.windMph)} mph wind` : ''
    const elapsedTag = formatDuration(effectiveJourneySec)
    const label = pos.arrived
      ? `Arrived at Destination (${pos.milepost.toFixed(0)} mi)`
      : `Rig (${pos.progressPct}% · ${elapsedTag}) · Mi ${pos.milepost.toFixed(0)}${windLabel} · ${pos.riskLevel}`

    L.marker([pos.lat, pos.lon], {
      pane: 'truckPane',
      icon: truckIcon,
    })
      .bindTooltip(label, { direction: 'top', offset: [0, -14] })
      .addTo(truckLayer)
  }, [selectedRoute, journeySeconds, hourOffset, darkMap])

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
    const isRiskMode = layerMode === 'risk'
    if (heatmapPane) {
      heatmapPane.style.opacity = isRiskMode
        ? darkMap
          ? '0.36'
          : '0.32'
        : darkMap
          ? '0.52'
          : '0.46'
    }

    if (!heatLayerRef.current) {
      heatLayerRef.current = new CorridorHeatmapLayer(activeFrameStats.points, stops, {
        pane: 'heatmapPane',
        attenuateLow: isRiskMode,
      }).addTo(map)
    } else {
      heatLayerRef.current.setData(activeFrameStats.points, stops, isRiskMode)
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

      {/* Bottom-left notice only when VITE_MAPTILER_API_KEY is missing */}
      {!MAPTILER_API_KEY && (
        <div className="pointer-events-none fixed bottom-3 left-3 z-[900] max-w-[min(360px,calc(100vw-24px))]">
          <div className="glass-panel rounded-xl px-3 py-1.5 font-mono text-[10px] text-[var(--text-warn)]">
            Base map tiles disabled: set <span className="font-semibold">VITE_MAPTILER_API_KEY</span>
          </div>
        </div>
      )}

      {/* Bottom-Center Ambient Radar / Corridor Telemetry Scan Status */}
      {isLoading ? (
        <div className="pointer-events-none fixed bottom-3 left-1/2 z-[900] w-[min(450px,calc(100vw-24px))] -translate-x-1/2">
          <div className="glass-panel-dark pointer-events-auto overflow-hidden rounded-2xl px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <Radio className="h-4 w-4 shrink-0 animate-pulse text-[var(--accent-primary)]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {pendingCorridor
                    ? `Scanning ${pendingCorridor.originLabel.split(',')[0]} → ${pendingCorridor.destLabel.split(',')[0]}`
                    : 'Scanning Truck Corridors'}
                </div>
                <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                  {slowLoadingHint
                    ? 'Open-Meteo busy — switching to MET Norway corridor fallback…'
                    : 'Fetching OSRM highways & 48h Open-Meteo telemetry…'}
                </div>
              </div>
              {onCancelAnalyze && (
                <button
                  type="button"
                  onClick={onCancelAnalyze}
                  aria-label="Cancel route analysis"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-1 font-mono text-[10px] font-semibold text-[var(--text-secondary)] transition hover:border-red-400/60 hover:text-red-300"
                >
                  <X className="h-3 w-3" />
                  Cancel
                </button>
              )}
            </div>
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--hud-pill-bg)]">
              <div className="spotter-scan-bar h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-primary)] to-transparent" />
            </div>
          </div>
        </div>
      ) : (
        !analysis?.routes?.length && (
          <div className="pointer-events-none fixed bottom-3 left-1/2 z-[900] hidden -translate-x-1/2 sm:block">
            <div className="glass-panel flex items-center gap-2 rounded-full px-3.5 py-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
              <Wind className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              <span>AMBIENT JET-STREAM · STANDBY VISUAL</span>
            </div>
          </div>
        )
      )}
    </div>
  )
}
