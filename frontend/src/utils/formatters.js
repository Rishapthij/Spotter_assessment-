export const RISK_META = {
  Low: {
    color: '#10b981',
    bgClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    dotClass: 'bg-emerald-400',
    barClass: 'bg-emerald-500',
  },
  Moderate: {
    color: '#f59e0b',
    bgClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    dotClass: 'bg-amber-400',
    barClass: 'bg-amber-500',
  },
  High: {
    color: '#f97316',
    bgClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
    dotClass: 'bg-orange-400',
    barClass: 'bg-orange-500',
  },
  Severe: {
    color: '#ef4444',
    bgClass: 'bg-red-500/15 text-red-300 border-red-500/40',
    dotClass: 'bg-red-400',
    barClass: 'bg-red-500',
  },
  'No Travel': {
    color: '#a855f7',
    bgClass: 'bg-purple-500/20 text-purple-200 border-purple-400/50',
    dotClass: 'bg-purple-400',
    barClass: 'bg-purple-500',
  },
  Unavailable: {
    color: '#64748b',
    bgClass: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
    dotClass: 'bg-slate-400',
    barClass: 'bg-slate-500',
  },
}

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
