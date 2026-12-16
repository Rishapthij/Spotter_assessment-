import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpDown,
  Calendar,
  CloudLightning,
  Loader2,
  MapPin,
  Navigation,
  Scale,
  Truck,
} from 'lucide-react'
import { fetchGeocodeSuggestions } from '../api/client'
import { getDefaultLocalDateTimeInput, localDateTimeInputToIso } from '../utils/formatters'

const SAMPLE_CORRIDORS = [
  { label: 'Chicago -> Denver', origin: 'Chicago, IL', destination: 'Denver, CO' },
  { label: 'Denver -> Salt Lake City', origin: 'Denver, CO', destination: 'Salt Lake City, UT' },
  { label: 'Buffalo -> Boston', origin: 'Buffalo, NY', destination: 'Boston, MA' },
]

function LocationAutocompleteInput({
  id,
  label,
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
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
        {label}
      </label>
      <div className="relative">
        <MapPin className={`pointer-events-none absolute left-3 top-2.5 h-4 w-4 ${iconColor}`} />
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
          className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] py-2 pl-9 pr-8 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60"
        />
        {loading && (
          <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-[var(--accent-primary)]" />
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

export default function TripPlannerForm({ onSubmit, isLoading, errorMessage }) {
  const [originText, setOriginText] = useState('Chicago, IL')
  const [originSelected, setOriginSelected] = useState(null)
  const [destText, setDestText] = useState('Denver, CO')
  const [destSelected, setDestSelected] = useState(null)
  const [departureLocal, setDepartureLocal] = useState(getDefaultLocalDateTimeInput)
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
    onSubmit({
      origin: 'Denver, CO',
      destination: 'Salt Lake City, UT',
      departure_time: isoDep,
      load_weight: 45000,
      interval_miles: 25,
    })
  }

  const handleSwapLocations = () => {
    setOriginText(destText)
    setOriginSelected(destSelected)
    setDestText(originText)
    setDestSelected(originSelected)
    setLocalError(null)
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
    <form onSubmit={handleFormSubmit} className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {SAMPLE_CORRIDORS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => handlePreset(preset)}
            className="rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:bg-[var(--accent-primary)]/12 hover:text-[var(--text-primary)]"
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          onClick={handleStormDemo}
          disabled={isLoading}
          title="Load and immediately analyze Denver -> Salt Lake City with 45,000 lb cargo"
          className="risk-badge-moderate inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-50"
        >
          <CloudLightning className="h-3 w-3" />
          Storm Demo (45k lb)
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
          }}
          onSelectSuggestion={(item) => {
            setOriginText(item.display_name)
            setOriginSelected(item)
          }}
          iconColor="text-[#10B981]"
        />

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleSwapLocations}
            title="Swap origin and destination"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--glass-border)] bg-[var(--hud-pill-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)]/60 hover:text-[var(--accent-primary)]"
          >
            <ArrowUpDown className="h-3 w-3" />
            Swap
          </button>
        </div>

        <LocationAutocompleteInput
          id="destination-input"
          label="Destination"
          placeholder="City, state, or lat, lon"
          text={destText}
          selectedLocation={destSelected}
          onTextChange={(val) => {
            setDestText(val)
            setDestSelected(null)
          }}
          onSelectSuggestion={(item) => {
            setDestText(item.display_name)
            setDestSelected(item)
          }}
          iconColor="text-[#F97316]"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="departure-input"
            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
          >
            Departure Date & Time
          </label>
          <div className="relative">
            <Calendar className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
            <input
              id="departure-input"
              type="datetime-local"
              value={departureLocal}
              onChange={(e) => setDepartureLocal(e.target.value)}
              className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] py-2 pl-8 pr-2 font-mono text-xs text-[var(--text-primary)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="weight-input"
            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
          >
            Cargo Load Weight (lb)
          </label>
          <div className="relative">
            <Scale className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
            <input
              id="weight-input"
              type="number"
              min="1"
              max="160000"
              step="500"
              value={loadWeight}
              onChange={(e) => setLoadWeight(e.target.value)}
              className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--hud-input-bg)] py-2 pl-8 pr-2 font-mono text-sm text-[var(--text-primary)] transition focus:border-[var(--accent-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]/60"
            />
          </div>
        </div>
      </div>

      {Number.isFinite(numericWeight) && numericWeight > 0 && (
        <div className="rounded-lg border border-[var(--glass-border)] bg-[var(--hud-subsurface)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
            <Truck className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>
              Active Load Rules (
              <span className="font-mono text-[var(--accent-secondary)]">
                {numericWeight.toLocaleString()} lb
              </span>
              )
            </span>
          </div>
          <p className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
            {numericWeight > 40000
              ? '35–44 mph wind -> Severe | 45–54 mph -> No Travel | >=55 mph -> No Travel'
              : numericWeight > 30000
                ? '45–54 mph wind -> No Travel | >=55 mph -> No Travel'
                : 'Standard thresholds apply (>=55 mph wind -> No Travel)'}
          </p>
        </div>
      )}

      <div>
        <span className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
          Weather Sampling Interval
        </span>
        <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-[var(--glass-border)] bg-[var(--hud-subsurface)] p-1">
          {[10, 25, 50].map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => setIntervalMiles(val)}
              className={`rounded-md py-1.5 font-mono text-xs font-semibold transition ${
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
