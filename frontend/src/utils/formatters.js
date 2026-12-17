export const RISK_META = {
  Low: {
    color: '#10B981',
    bgClass: 'risk-badge-low',
    dotClass: 'bg-[#10B981]',
    barClass: 'bg-[#10B981]',
  },
  Moderate: {
    color: '#FBBF24',
    bgClass: 'risk-badge-moderate',
    dotClass: 'bg-[#FBBF24]',
    barClass: 'bg-[#FBBF24]',
  },
  High: {
    color: '#F97316',
    bgClass: 'risk-badge-high',
    dotClass: 'bg-[#F97316]',
    barClass: 'bg-[#F97316]',
  },
  Severe: {
    color: '#EF4444',
    bgClass: 'risk-badge-severe',
    dotClass: 'bg-[#EF4444]',
    barClass: 'bg-[#EF4444]',
  },
  'No Travel': {
    color: '#C084FC',
    bgClass: 'risk-badge-no-travel',
    dotClass: 'bg-[#C084FC]',
    barClass: 'bg-[#C084FC]',
  },
  Unavailable: {
    color: '#94A3B8',
    bgClass: 'risk-badge-unavailable',
    dotClass: 'bg-[#94A3B8]',
    barClass: 'bg-[#94A3B8]',
  },
}

export const CHECKPOINT_EXPLANATIONS = {
  Low: 'Normal driving; below wind & precip caution thresholds.',
  Moderate: 'Caution advised; 25–34 mph wind, 0.10–0.24 in/hr rain, or 0.50–0.99 in/hr snow.',
  High: 'Hazardous conditions; 35–44 mph wind (Severe if >40k lb load), 0.25–0.49 rain, or 1.00–1.99 snow.',
  Severe: 'Dangerous weather; 45–54 mph wind (No Travel if >30k lb load), 0.50–1.00 rain, or 2.00–3.00 snow.',
  'No Travel': 'Unsafe to dispatch; >=55 mph wind, >1.00 in/hr rain, >3.00 in/hr snow, or load rule.',
  Unavailable: 'Missing or beyond forecast horizon; never treated as Low risk.',
}

/**
 * Theme-aware heatmap rendering thresholds & color stops aligned with backend risk rules
 * and normalizeMetricValue() in RouteMap.jsx.
 */
export function getWeatherLayers(theme = 'dark') {
  const isLight = theme === 'light'

  return {
    risk: {
      id: 'risk',
      label: 'Combined Risk',
      unit: 'Severity',
      title: 'Heatmap · Combined Risk',
      emptyLabel: 'Forecast telemetry unavailable at this hour',
      stops: isLight
        ? [
            [0.15, [14, 116, 144]], // #0E7490 calm deep teal so green Low checkpoints pop clearly
            [0.42, [217, 119, 6]], // #D97706
            [0.68, [234, 88, 12]], // #EA580C
            [0.9, [220, 38, 38]], // #DC2626
            [1.0, [147, 51, 234]], // #9333EA
          ]
        : [
            [0.15, [13, 148, 136]], // #0D9488 muted teal backdrop so Low checkpoints stay crisp
            [0.42, [251, 191, 36]], // #FBBF24
            [0.68, [249, 115, 22]], // #F97316
            [0.9, [239, 68, 68]], // #EF4444
            [1.0, [192, 132, 252]], // #C084FC
          ],
      gradientCss: isLight
        ? 'linear-gradient(90deg, #0E7490 0%, #D97706 32%, #EA580C 62%, #DC2626 88%, #9333EA 100%)'
        : 'linear-gradient(90deg, #0D9488 0%, #FBBF24 32%, #F97316 62%, #EF4444 88%, #C084FC 100%)',
      ticks: ['Low', 'Mod', 'High', 'Sev', 'No Trv'],
      ranges: [
        { label: 'Low', range: 'Below caution limits', color: isLight ? '#059669' : '#10B981' },
        { label: 'Moderate', range: '25+ mph / light storm', color: isLight ? '#D97706' : '#FBBF24' },
        { label: 'High', range: '35+ mph / heavy precip', color: isLight ? '#EA580C' : '#F97316' },
        { label: 'Severe', range: '45+ mph / severe storm', color: isLight ? '#DC2626' : '#EF4444' },
        { label: 'No Travel', range: '55+ mph / extreme / load rule', color: isLight ? '#9333EA' : '#C084FC' },
        { label: 'Unavailable', range: 'Missing telemetry (not drawn)', color: '#94A3B8' },
      ],
    },
    wind: {
      id: 'wind',
      label: 'Wind',
      unit: 'mph',
      title: 'Heatmap · Wind Speed (mph)',
      emptyLabel: 'Wind telemetry unavailable at this hour',
      stops: isLight
        ? [
            [0.0, [2, 132, 199]], // #0284C7
            [0.27, [6, 182, 212]], // #06B6D4
            [0.45, [217, 119, 6]], // #D97706
            [0.64, [234, 88, 12]], // #EA580C
            [0.82, [220, 38, 38]], // #DC2626
            [1.0, [147, 51, 234]], // #9333EA
          ]
        : [
            [0.0, [6, 182, 212]], // #06B6D4
            [0.27, [56, 189, 248]], // #38BDF8
            [0.45, [251, 191, 36]], // #FBBF24
            [0.64, [249, 115, 22]], // #F97316
            [0.82, [239, 68, 68]], // #EF4444
            [1.0, [192, 132, 252]], // #C084FC
          ],
      gradientCss: isLight
        ? 'linear-gradient(90deg, #0284C7 0%, #06B6D4 27%, #D97706 45%, #EA580C 64%, #DC2626 82%, #9333EA 100%)'
        : 'linear-gradient(90deg, #06B6D4 0%, #38BDF8 27%, #FBBF24 45%, #F97316 64%, #EF4444 82%, #C084FC 100%)',
      ticks: ['0', '25', '35', '45', '55+ mph'],
      ranges: [
        { label: '< 25 mph', range: 'Low wind (calm to breezy)', color: isLight ? '#0284C7' : '#38BDF8' },
        { label: '25 – <35 mph', range: 'Moderate crosswinds', color: isLight ? '#D97706' : '#FBBF24' },
        { label: '35 – <45 mph', range: 'High (Severe if >40k lb load)', color: isLight ? '#EA580C' : '#F97316' },
        { label: '45 – <55 mph', range: 'Severe (No Travel if >30k lb)', color: isLight ? '#DC2626' : '#EF4444' },
        { label: '>= 55 mph', range: 'No Travel for any load', color: isLight ? '#9333EA' : '#C084FC' },
      ],
    },
    rain: {
      id: 'rain',
      label: 'Rain',
      unit: 'in/hr',
      title: 'Heatmap · Rainfall (in/hr)',
      emptyLabel: 'Dry (0.00 in/hr) across corridor at this hour',
      stops: isLight
        ? [
            [0.08, [37, 99, 235]], // #2563EB
            [0.2, [29, 78, 216]], // #1D4ED8
            [0.4, [67, 56, 202]], // #4338CA
            [0.75, [109, 40, 217]], // #6D28D9
            [1.0, [162, 28, 175]], // #A21CAF
          ]
        : [
            [0.08, [56, 189, 248]], // #38BDF8
            [0.2, [59, 130, 246]], // #3B82F6
            [0.4, [99, 102, 241]], // #6366F1
            [0.75, [139, 92, 246]], // #8B5CF6
            [1.0, [217, 70, 239]], // #D946EF
          ],
      gradientCss: isLight
        ? 'linear-gradient(90deg, #2563EB 0%, #1D4ED8 20%, #4338CA 40%, #6D28D9 75%, #A21CAF 100%)'
        : 'linear-gradient(90deg, #38BDF8 0%, #3B82F6 20%, #6366F1 40%, #8B5CF6 75%, #D946EF 100%)',
      ticks: ['>0', '0.10', '0.25', '0.50', '1.00+'],
      ranges: [
        { label: '>0 – <0.10 in/hr', range: 'Light rain (Low)', color: isLight ? '#2563EB' : '#38BDF8' },
        { label: '0.10 – <0.25', range: 'Moderate rain', color: isLight ? '#1D4ED8' : '#3B82F6' },
        { label: '0.25 – <0.50', range: 'Heavy rain (High)', color: isLight ? '#4338CA' : '#6366F1' },
        { label: '0.50 – 1.00', range: 'Downpour (Severe)', color: isLight ? '#6D28D9' : '#8B5CF6' },
        { label: '> 1.00 in/hr', range: 'Extreme flood risk (No Travel)', color: isLight ? '#A21CAF' : '#D946EF' },
      ],
    },
    snow: {
      id: 'snow',
      label: 'Snow',
      unit: 'in/hr',
      title: 'Heatmap · Snowfall (in/hr)',
      emptyLabel: 'No snowfall (0.00 in/hr) across corridor at this hour',
      // Distinct Purple / Amethyst / Magenta-Violet winter storm palette
      stops: isLight
        ? [
            [0.08, [139, 92, 246]], // #8B5CF6
            [0.25, [124, 58, 237]], // #7C3AED
            [0.5, [162, 28, 175]], // #A21CAF
            [0.85, [190, 24, 93]], // #BE185D
            [1.0, [220, 38, 38]], // #DC2626
          ]
        : [
            [0.08, [192, 132, 252]], // #C084FC
            [0.25, [168, 85, 247]], // #A855F7
            [0.5, [217, 70, 239]], // #D946EF
            [0.85, [244, 63, 94]], // #F43F5E
            [1.0, [239, 68, 68]], // #EF4444
          ],
      gradientCss: isLight
        ? 'linear-gradient(90deg, #8B5CF6 0%, #7C3AED 25%, #A21CAF 50%, #BE185D 85%, #DC2626 100%)'
        : 'linear-gradient(90deg, #C084FC 0%, #A855F7 25%, #D946EF 50%, #F43F5E 85%, #EF4444 100%)',
      ticks: ['>0', '0.50', '1.00', '2.00', '3.00+'],
      ranges: [
        { label: '>0 – <0.50 in/hr', range: 'Light flurries (Low)', color: isLight ? '#8B5CF6' : '#C084FC' },
        { label: '0.50 – <1.00', range: 'Moderate snow', color: isLight ? '#7C3AED' : '#A855F7' },
        { label: '1.00 – <2.00', range: 'Heavy snow (High)', color: isLight ? '#A21CAF' : '#D946EF' },
        { label: '2.00 – 3.00', range: 'Severe storm', color: isLight ? '#BE185D' : '#F43F5E' },
        { label: '> 3.00 in/hr', range: 'Whiteout / No Travel', color: isLight ? '#DC2626' : '#EF4444' },
      ],
    },
  }
}

export const WEATHER_LAYERS = getWeatherLayers('dark')

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const totalMins = Math.round(seconds / 60)
  const days = Math.floor(totalMins / (60 * 24))
  const hours = Math.floor((totalMins % (60 * 24)) / 60)
  const mins = totalMins % 60
  if (days > 0) return `${days}d ${hours}h ${mins}m`
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`
  return `${mins}m`
}

export function formatEta(isoUtc) {
  if (!isoUtc) return { local: '—', utc: '—' }
  const date = new Date(isoUtc)
  if (Number.isNaN(date.getTime())) return { local: '—', utc: '—' }

  const local = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date)

  const utc = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(date)

  return { local, utc: `${utc} UTC` }
}

export function getDefaultLocalDateTimeInput() {
  const now = new Date()
  now.setMinutes(0, 0, 0)
  now.setHours(now.getHours() + 1)
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`
}

export function localDateTimeInputToIso(localStr) {
  if (!localStr) return ''
  const dt = new Date(localStr)
  if (Number.isNaN(dt.getTime())) return ''
  return dt.toISOString()
}

export function isoToLocalDateTimeInput(isoStr) {
  if (!isoStr) return getDefaultLocalDateTimeInput()
  const dt = new Date(isoStr)
  if (Number.isNaN(dt.getTime())) return getDefaultLocalDateTimeInput()
  const pad = (n) => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}

/**
 * Distinct per-corridor color identity so Route A, Route B, and Route C each keep
 * an unmistakable color on the map, legend, and route comparison cards.
 */
export function getRouteStyleMeta(index = 0, darkMap = true) {
  const idx = Math.max(0, Number(index) || 0)
  if (idx === 0) {
    return darkMap
      ? {
          line: '#38BDF8',
          glow: '#38BDF8',
          pillText: '#BAE6FD',
          pillBorder: 'rgba(56,189,248,0.88)',
        }
      : {
          line: '#0284C7',
          glow: '#0284C7',
          pillText: '#0369A1',
          pillBorder: 'rgba(2,132,199,0.85)',
        }
  }
  if (idx === 1) {
    return darkMap
      ? {
          line: '#E2E8F0',
          glow: '#CBD5E1',
          pillText: '#F1F5F9',
          pillBorder: 'rgba(226,232,240,0.65)',
        }
      : {
          line: '#334155',
          glow: '#475569',
          pillText: '#1E293B',
          pillBorder: 'rgba(51,65,85,0.65)',
        }
  }
  if (idx === 2) {
    return darkMap
      ? {
          line: '#E879F9',
          glow: '#D946EF',
          pillText: '#F5D0FE',
          pillBorder: 'rgba(232,121,249,0.8)',
        }
      : {
          line: '#A21CAF',
          glow: '#C026D3',
          pillText: '#86198F',
          pillBorder: 'rgba(162,28,175,0.75)',
        }
  }
  return darkMap
    ? {
        line: '#FACC15',
        glow: '#EAB308',
        pillText: '#FEF08A',
        pillBorder: 'rgba(250,204,21,0.75)',
      }
    : {
        line: '#B45309',
        glow: '#D97706',
        pillText: '#92400E',
        pillBorder: 'rgba(180,83,9,0.75)',
      }
}
