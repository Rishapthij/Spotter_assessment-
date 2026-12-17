import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpDown,
  Calendar,
  Clock,
  CloudLightning,
  Loader2,
  MapPin,
  Navigation,
  Scale,
  Truck,
  X,
} from 'lucide-react'
import { fetchGeocodeSuggestions } from '../api/client'
import { getDefaultLocalDateTimeInput, localDateTimeInputToIso } from '../utils/formatters'

const SAMPLE_CORRIDORS = [
  {
    label: 'Chicago → Denver',
    origin: 'Chicago, IL',
    destination: 'Denver, CO',
    originPreview: { lat: 41.8781, lon: -87.6298, display_name: 'Chicago, IL' },
    destPreview: { lat: 39.7392, lon: -104.9903, display_name: 'Denver, CO' },
  },
  {
    label: 'Denver → Salt Lake',
    origin: 'Denver, CO',
    destination: 'Salt Lake City, UT',
    originPreview: { lat: 39.7392, lon: -104.9903, display_name: 'Denver, CO' },
    destPreview: { lat: 40.7608, lon: -111.891, display_name: 'Salt Lake City, UT' },
  },
  {
    label: 'Buffalo → Boston',
    origin: 'Buffalo, NY',
    destination: 'Boston, MA',
    originPreview: { lat: 42.8864, lon: -78.8784, display_name: 'Buffalo, NY' },
    destPreview: { lat: 42.3601, lon: -71.0589, display_name: 'Boston, MA' },
  },
]

function LocationAutocompleteInput({
  id,
  label,
  headerAction,
  placeholder,
  text,
  selectedLocation,
  onTextChange,
  onSelectSuggestion,
  iconColor,
}) {
  const [suggestions, setSuggestions] = useState([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [dirtySearch, setDirtySearch] = useState(false)
  const containerRef = useRef(null)

  useEffect(() => {
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [])

  useEffect(() => {
    const q = text.trim()
    if (!dirtySearch || q.length < 2 || selectedLocation) {
      return undefined
    }

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const results = await fetchGeocodeSuggestions(q, controller.signal)
        setSuggestions(results)
        setOpen(results.length > 0)
      } catch (err) {
        if (err.name !== 'AbortError') {
          setSuggestions([])
        }
      } finally {
        setLoading(false)
      }
    }, 350)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [text, selectedLocation, dirtySearch])

  return (
    <div ref={containerRef} className="relative">
      <div className="mb-1 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-medium text-[var(--text-secondary)]">
          {label}
        </label>
        {headerAction}
      </div>
      <div className="relative">
        <MapPin className={`pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 ${iconColor}`} />
        <input
          id={id}
          type="text"
          value={text}
          onChange={(e) => {
            const nextVal = e.target.value
            if (nextVal.trim().length < 2) {
              setSuggestions([])
              setOpen(false)
              setLoading(false)
              setDirtySearch(false)
            } else {
              setDirtySearch(true)
            }
            onTextChange(nextVal)
          }}
          onFocus={() => {
            if (dirtySearch && suggestions.length > 0 && !selectedLocation) setOpen(true)
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] py-1.5 pl-8 pr-8 text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60"
        />
        {loading ? (
          <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
        ) : (
          text && (
            <button
              type="button"
              onClick={() => {
                setDirtySearch(false)
                setSuggestions([])
                setOpen(false)
                onTextChange('')
              }}
              aria-label={`Clear ${label}`}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--hud-pill-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )
        )}
      </div>
      {open && suggestions.length > 0 && (
        <ul className="glass-panel-dark absolute z-40 mt-1 max-h-52 w-full overflow-auto rounded-xl py-1">
          {suggestions.map((item, idx) => (
            <li key={`${item.lat}-${item.lon}-${idx}`}>
              <button
                type="button"
                onClick={() => {
                  setDirtySearch(false)
                  onSelectSuggestion(item)
                  setOpen(false)
                  setSuggestions([])
                }}
                className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-[var(--text-primary)] transition hover:bg-[var(--hud-pill-hover)]"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                <span>{item.display_name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const MONTH_OPTIONS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

const BASE_MINUTE_OPTIONS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]
const BASE_CURRENT_YEAR = new Date().getFullYear()

function formatLocalDateTimeValue(dateObj) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}T${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`
}

function parseLocalDateTimeParts(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value || '')
  if (!match) {
    const fallback = new Date()
    return {
      year: fallback.getFullYear(),
      month: fallback.getMonth() + 1,
      day: fallback.getDate(),
      hour24: fallback.getHours(),
      minute: fallback.getMinutes(),
    }
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour24: Number(match[4]),
    minute: Number(match[5]),
  }
}

function buildLocalDateTimeString({ year, month, day, hour24, minute }) {
  const maxDay = new Date(year, month, 0).getDate()
  const clampedDay = Math.min(Math.max(1, day), maxDay)
  const pad = (n) => String(n).padStart(2, '0')
  return `${year}-${pad(month)}-${pad(clampedDay)}T${pad(hour24)}:${pad(minute)}`
}

function DepartureDateTimePicker({ value, onChange }) {
  const parts = parseLocalDateTimeParts(value)
  const maxDaysInMonth = new Date(parts.year, parts.month, 0).getDate()
  const yearSet = new Set([
    BASE_CURRENT_YEAR - 1,
    BASE_CURRENT_YEAR,
    BASE_CURRENT_YEAR + 1,
    BASE_CURRENT_YEAR + 2,
    parts.year,
  ])
  const yearOptions = Array.from(yearSet).sort((a, b) => a - b)

  const period = parts.hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = parts.hour24 % 12 || 12

  const minuteOptions = BASE_MINUTE_OPTIONS.includes(parts.minute)
    ? BASE_MINUTE_OPTIONS
    : [...BASE_MINUTE_OPTIONS, parts.minute].sort((a, b) => a - b)

  const updateParts = (patch) => {
    onChange(buildLocalDateTimeString({ ...parts, ...patch }))
  }

  const applyQuickPreset = (presetType) => {
    const d = new Date()
    if (presetType === 'now') {
      onChange(formatLocalDateTimeValue(d))
    } else if (presetType === '+1h') {
      d.setMinutes(0, 0, 0)
      d.setHours(d.getHours() + 1)
      onChange(formatLocalDateTimeValue(d))
    } else if (presetType === '+3h') {
      d.setMinutes(0, 0, 0)
      d.setHours(d.getHours() + 3)
      onChange(formatLocalDateTimeValue(d))
    } else if (presetType === 'tomorrow6am') {
      d.setDate(d.getDate() + 1)
      d.setHours(6, 0, 0, 0)
      onChange(formatLocalDateTimeValue(d))
    }
  }

  const handleHour12Change = (newHour12) => {
    const h = Number(newHour12)
    const nextHour24 = period === 'AM' ? (h === 12 ? 0 : h) : h === 12 ? 12 : h + 12
    updateParts({ hour24: nextHour24 })
  }

  const handlePeriodChange = (nextPeriod) => {
    if (nextPeriod === period) return
    const nextHour24 = nextPeriod === 'AM' ? parts.hour24 - 12 : parts.hour24 + 12
    updateParts({ hour24: nextHour24 })
  }

  const selectClass =
    'h-8 w-full min-w-0 cursor-pointer rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] px-2 font-mono text-xs text-[var(--text-primary)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60'

  return (
    <div className="space-y-2 rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)]/65 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--text-secondary)]">
          Departure Date &amp; Time
        </span>
        <div className="flex items-center gap-1">
          {[
            { id: 'now', label: 'Now' },
            { id: '+1h', label: '+1h' },
            { id: '+3h', label: '+3h' },
            { id: 'tomorrow6am', label: 'Tom 6A' },
          ].map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyQuickPreset(preset.id)}
              className="rounded border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:text-[var(--accent-primary)]"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Aligned 3-column grid for Date (Day / Month / Year) */}
      <div className="grid grid-cols-[28px_1fr] items-center gap-1.5">
        <div className="flex h-8 w-7 items-center justify-center rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)]/60 text-[var(--text-muted)]">
          <Calendar className="h-3.5 w-3.5" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <select
            aria-label="Departure day"
            value={parts.day}
            onChange={(e) => updateParts({ day: Number(e.target.value) })}
            className={selectClass}
          >
            {Array.from({ length: maxDaysInMonth }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {String(d).padStart(2, '0')}
              </option>
            ))}
          </select>
          <select
            aria-label="Departure month"
            value={parts.month}
            onChange={(e) => updateParts({ month: Number(e.target.value) })}
            className={selectClass}
          >
            {MONTH_OPTIONS.map((label, idx) => (
              <option key={label} value={idx + 1}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Departure year"
            value={parts.year}
            onChange={(e) => updateParts({ year: Number(e.target.value) })}
            className={selectClass}
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Aligned 3-column grid for Time (Hour / Minute / AM-PM) */}
      <div className="grid grid-cols-[28px_1fr] items-center gap-1.5">
        <div className="flex h-8 w-7 items-center justify-center rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)]/60 text-[var(--text-muted)]">
          <Clock className="h-3.5 w-3.5" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <select
            aria-label="Departure hour"
            value={hour12}
            onChange={(e) => handleHour12Change(e.target.value)}
            className={selectClass}
          >
            {[12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')} hr
              </option>
            ))}
          </select>
          <select
            aria-label="Departure minute"
            value={parts.minute}
            onChange={(e) => updateParts({ minute: Number(e.target.value) })}
            className={selectClass}
          >
            {minuteOptions.map((m) => (
              <option key={m} value={m}>
                :{String(m).padStart(2, '0')}
              </option>
            ))}
          </select>
          <div
            role="group"
            aria-label="AM or PM"
            className="grid h-8 grid-cols-2 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] p-0.5"
          >
            {['AM', 'PM'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => handlePeriodChange(p)}
                aria-pressed={period === p}
                className={`rounded-md font-mono text-[11px] font-semibold transition ${
                  period === p
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-contrast)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function TripPlannerForm({
  onSubmit,
  onLocationPreview,
  departureLocal: controlledDeparture,
  onDepartureChange,
  isLoading,
  errorMessage,
}) {
  const [originText, setOriginText] = useState('Chicago, IL')
  const [originSelected, setOriginSelected] = useState(null)
  const [destText, setDestText] = useState('Denver, CO')
  const [destSelected, setDestSelected] = useState(null)
  const [internalDeparture, setInternalDeparture] = useState(getDefaultLocalDateTimeInput)
  const departureLocal = controlledDeparture ?? internalDeparture
  const setDepartureLocal = onDepartureChange ?? setInternalDeparture
  const [loadWeight, setLoadWeight] = useState('35000')
  const [intervalMiles, setIntervalMiles] = useState(25)
  const [localError, setLocalError] = useState(null)

  const numericWeight = Number(loadWeight)

  const handlePreset = (preset) => {
    setOriginSelected(null)
    setDestSelected(null)
    setOriginText(preset.origin)
    setDestText(preset.destination)
    setLocalError(null)
    onLocationPreview?.(preset.originPreview, preset.destPreview)
  }

  const handleStormDemo = () => {
    const isoDep = localDateTimeInputToIso(departureLocal) || new Date(Date.now() + 3600000).toISOString()
    setOriginSelected(null)
    setDestSelected(null)
    setOriginText('Denver, CO')
    setDestText('Salt Lake City, UT')
    setLoadWeight('45000')
    setIntervalMiles(25)
    setLocalError(null)
    onLocationPreview?.(
      { lat: 39.7392, lon: -104.9903, display_name: 'Denver, CO' },
      { lat: 40.7608, lon: -111.891, display_name: 'Salt Lake City, UT' },
    )
    onSubmit({
      origin: 'Denver, CO',
      destination: 'Salt Lake City, UT',
      departure_time: isoDep,
      load_weight: 45000,
      interval_miles: 25,
    })
  }

  const handleSwapLocations = () => {
    const nextOriginSel = destSelected
    const nextDestSel = originSelected
    setOriginText(destText)
    setOriginSelected(nextOriginSel)
    setDestText(originText)
    setDestSelected(nextDestSel)
    setLocalError(null)
    onLocationPreview?.(nextOriginSel, nextDestSel)
  }

  const handleFormSubmit = (e) => {
    e.preventDefault()
    setLocalError(null)

    if (!originText.trim() || !destText.trim()) {
      setLocalError('Please enter both an origin and a destination.')
      return
    }
    const isoDep = localDateTimeInputToIso(departureLocal)
    if (!isoDep) {
      setLocalError('Please enter a valid departure date and time.')
      return
    }
    if (!Number.isFinite(numericWeight) || numericWeight <= 0 || numericWeight > 160000) {
      setLocalError('Load weight must be between 1 and 160,000 lb.')
      return
    }

    onSubmit({
      origin: originSelected || originText.trim(),
      destination: destSelected || destText.trim(),
      departure_time: isoDep,
      load_weight: numericWeight,
      interval_miles: intervalMiles,
    })
  }

  return (
    <form onSubmit={handleFormSubmit} className="space-y-2.5">
      <div className="grid grid-cols-2 gap-1.5">
        {SAMPLE_CORRIDORS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => handlePreset(preset)}
            className="truncate rounded-lg border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:bg-[var(--accent-primary)]/12 hover:text-[var(--text-primary)]"
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          onClick={handleStormDemo}
          disabled={isLoading}
          title="Load and immediately analyze Denver -> Salt Lake City with 45,000 lb cargo"
          className="risk-badge-moderate inline-flex items-center justify-center gap-1 truncate rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-50"
        >
          <CloudLightning className="h-3 w-3 shrink-0" />
          <span className="truncate">Storm Demo (45k)</span>
        </button>
      </div>

      <div className="space-y-2">
        <LocationAutocompleteInput
          id="origin-input"
          label="Origin"
          placeholder="City, state, or lat, lon"
          text={originText}
          selectedLocation={originSelected}
          onTextChange={(val) => {
            setOriginText(val)
            setOriginSelected(null)
            onLocationPreview?.(null, destSelected)
          }}
          onSelectSuggestion={(item) => {
            setOriginText(item.display_name)
            setOriginSelected(item)
            onLocationPreview?.(item, destSelected)
          }}
          iconColor="text-[#10B981]"
        />

        <LocationAutocompleteInput
          id="destination-input"
          label="Destination"
          headerAction={
            <button
              type="button"
              onClick={handleSwapLocations}
              title="Swap origin and destination"
              className="inline-flex items-center gap-1 rounded border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:text-[var(--accent-primary)]"
            >
              <ArrowUpDown className="h-2.5 w-2.5" />
              Swap
            </button>
          }
          placeholder="City, state, or lat, lon"
          text={destText}
          selectedLocation={destSelected}
          onTextChange={(val) => {
            setDestText(val)
            setDestSelected(null)
            onLocationPreview?.(originSelected, null)
          }}
          onSelectSuggestion={(item) => {
            setDestText(item.display_name)
            setDestSelected(item)
            onLocationPreview?.(originSelected, item)
          }}
          iconColor="text-[#F97316]"
        />
      </div>

      <DepartureDateTimePicker value={departureLocal} onChange={setDepartureLocal} />

      <div className="space-y-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--hud-subsurface)]/65 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="weight-input"
            className="text-[11px] font-medium text-[var(--text-secondary)]"
          >
            Cargo Load Weight (lb)
          </label>
          <div className="flex items-center gap-1">
            {[
              { label: '20k', value: '20000' },
              { label: '35k', value: '35000' },
              { label: '45k', value: '45000' },
            ].map((w) => (
              <button
                key={w.label}
                type="button"
                onClick={() => setLoadWeight(w.value)}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium transition ${
                  loadWeight === w.value
                    ? 'border-[var(--accent-primary)]/70 bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]'
                    : 'border-[var(--glass-border)] bg-[var(--hud-pill-bg)] text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/50 hover:text-[var(--text-primary)]'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          <Scale className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            id="weight-input"
            type="number"
            min="1"
            max="160000"
            step="500"
            value={loadWeight}
            onChange={(e) => setLoadWeight(e.target.value)}
            className="h-8 w-full rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] pl-8 pr-3 font-mono text-xs text-[var(--text-primary)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60"
          />
        </div>
        {Number.isFinite(numericWeight) && numericWeight > 0 && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-secondary)]">
              <Truck className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" />
              <span>Wind Load-Rule Tiers</span>
            </div>
            <div className="grid grid-cols-1 gap-1 font-mono text-[9.5px]">
              {[
                {
                  active: true,
                  tier: 'Base (All Loads)',
                  rule: '>=55 mph -> No Travel',
                },
                {
                  active: numericWeight > 30000,
                  tier: '>30k lb',
                  rule: '45–54 mph -> No Travel',
                },
                {
                  active: numericWeight > 40000,
                  tier: '>40k lb',
                  rule: '35–44 mph -> Severe',
                },
              ].map((item) => (
                <div
                  key={item.tier}
                  className={`flex items-center justify-between rounded px-1.5 py-0.5 transition ${
                    item.active
                      ? 'border border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/12 text-[var(--text-primary)]'
                      : 'border border-transparent bg-[var(--hud-pill-bg)]/40 text-[var(--text-muted)] opacity-60'
                  }`}
                >
                  <span className="font-semibold">{item.tier}</span>
                  <span>{item.rule}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div>
        <span className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
          Weather Sampling Interval
        </span>
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-subsurface)] p-1">
          {[10, 25, 50].map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => setIntervalMiles(val)}
              className={`rounded-md py-1 font-mono text-[11px] font-semibold transition ${
                intervalMiles === val
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-contrast)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--hud-pill-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              Every {val} mi
            </button>
          ))}
        </div>
      </div>

      {(localError || errorMessage) && (
        <div className="risk-badge-severe rounded-lg border px-3 py-2 text-xs">
          {localError || errorMessage}
        </div>
      )}

      <button
        type="submit"
        disabled={isLoading}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-[var(--accent-contrast)] shadow-md transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isLoading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Analyzing Truck Routes & Weather...
          </>
        ) : (
          <>
            <Navigation className="h-4 w-4" />
            Find Safest Truck Route
          </>
        )}
      </button>
    </form>
  )
}
