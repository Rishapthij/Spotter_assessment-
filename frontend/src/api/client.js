const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')

async function parseResponse(res) {
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`Unexpected non-JSON response (HTTP ${res.status})`)
  }
  if (!res.ok) {
    const msg =
      data?.error?.message ||
      data?.message ||
      `Request failed with status ${res.status}`
    throw new Error(msg)
  }
  return data
}

export async function fetchGeocodeSuggestions(query, signal) {
  const url = `${API_BASE}/api/geocode/?q=${encodeURIComponent(query)}`
  const res = await fetch(url, { signal })
  const data = await parseResponse(res)
  return data.results || []
}

export async function analyzeRoutes(payload, signal) {
  const url = `${API_BASE}/api/routes/analyze/`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  return parseResponse(res)
}
