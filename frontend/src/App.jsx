import { Fragment, useEffect, useState } from 'react'
import { MapContainer, TileLayer, Polyline, CircleMarker, Popup, useMap } from 'react-leaflet'
import { ArrowDownUp, ArrowRight, BadgeCheck, CalendarDays, Check, ChevronDown, Clock3, Cloud, CloudDrizzle, CloudSnow, Compass, Gauge, Info, Layers3, LoaderCircle, MapPin, Navigation, Route, ShieldAlert, ShieldCheck, Truck, Wind, X } from 'lucide-react'

const API_BASE = import.meta.env.VITE_API_URL || ''
const LEVEL_COLORS = { 'Low': '#29a77b', 'Moderate': '#e3ad42', 'High': '#ed7b42', 'Severe': '#d94f5c', 'No Travel': '#712d45' }
const routesColors = ['#149a83', '#5274ce', '#9a6ce0']

function localDateTime(offsetHours = 3) {
  const d = new Date(Date.now() + offsetHours * 3600000)
  d.setMinutes(0, 0, 0)
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

function formatDate(value) {
  return new Date(value).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
function formatDuration(seconds) {
  const hours = Math.floor(seconds / 3600)
  const mins = Math.round((seconds % 3600) / 60)
  return `${hours}h ${mins}m`
}
function levelClass(value) { return `risk-${value.toLowerCase().replace(' ', '-')}` }

const RISK_LEVELS = ['Low', 'Moderate', 'High', 'Severe', 'No Travel']
const RISK_SCORE = { Low: 0, Moderate: 1, High: 2, Severe: 3, 'No Travel': 4 }

async function providerJson(url) {
  const response = await fetch(url)
  if (response.status === 429) throw new Error('The weather service is rate-limited right now. Please try again shortly.')
  if (!response.ok) throw new Error(`Weather service returned HTTP ${response.status}. Please try again shortly.`)
  return response.json()
}

async function geocodeLocation(query) {
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search')
  url.search = new URLSearchParams({ name: query, count: '1', language: 'en', format: 'json' })
  const result = await providerJson(url)
  const place = result.results?.[0]
  if (!place) throw new Error(`Could not find “${query}”. Try a city, state, or postal code.`)
  return { name: [place.name, place.admin1, place.country].filter(Boolean).join(', '), lat: place.latitude, lon: place.longitude }
}

function checkpointKey(point) { return `${Number(point.lat).toFixed(4)}:${Number(point.lon).toFixed(4)}` }

async function fetchCheckpointWeather(routes, departure) {
  const unique = new Map()
  for (const route of routes) for (const point of route.checkpoints) {
    const key = checkpointKey(point)
    if (!unique.has(key)) unique.set(key, { lat: Number(point.lat), lon: Number(point.lon) })
  }
  const locations = [...unique.entries()]
  const dayStart = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)
  const forecastEnd = Math.max(new Date(departure).getTime() + 48 * 3600000, ...routes.flatMap(route => route.checkpoints.map(point => new Date(point.arrivalTime).getTime())))
  const forecastDays = Math.max(1, Math.min(16, Math.ceil((forecastEnd - dayStart.getTime()) / 86400000) + 1))
  const forecasts = new Map()
  for (let start = 0; start < locations.length; start += 20) {
    const batch = locations.slice(start, start + 20)
    const url = new URL('https://api.open-meteo.com/v1/forecast')
    url.search = new URLSearchParams({
      latitude: batch.map(([, point]) => point.lat.toFixed(4)).join(','),
      longitude: batch.map(([, point]) => point.lon.toFixed(4)).join(','),
      hourly: 'wind_speed_10m,rain,snowfall', wind_speed_unit: 'mph', precipitation_unit: 'inch',
      timezone: 'UTC', forecast_days: String(forecastDays), timeformat: 'unixtime',
    })
    const result = await providerJson(url)
    const payloads = Array.isArray(result) ? result : [result]
    if (payloads.length !== batch.length) throw new Error('Weather service returned an incomplete checkpoint forecast. Please try again.')
    payloads.forEach((payload, index) => {
      const hourly = payload.hourly || {}
      const records = (hourly.time || []).map((time, i) => ({
        time: Number(time),
        wind: Number(hourly.wind_speed_10m?.[i] || 0),
        rain: Number(hourly.rain?.[i] || 0),
        snow: Number(hourly.snowfall?.[i] || 0) / 2.54,
      }))
      forecasts.set(batch[index][0], records)
    })
  }
  return forecasts
}

function classifyWeather(windMph, rainInHr, snowInHr, loadLb) {
  let wind = windMph < 25 ? 'Low' : windMph < 35 ? 'Moderate' : windMph < 45 ? 'High' : windMph < 55 ? 'Severe' : 'No Travel'
  const rain = rainInHr < 0.1 ? 'Low' : rainInHr <= 0.25 ? 'Moderate' : rainInHr <= 0.5 ? 'High' : rainInHr <= 1 ? 'Severe' : 'No Travel'
  const snow = snowInHr < 0.5 ? 'Low' : snowInHr <= 1 ? 'Moderate' : snowInHr <= 2 ? 'High' : snowInHr <= 3 ? 'Severe' : 'No Travel'
  const loadRules = []
  if (windMph >= 55) { wind = 'No Travel'; loadRules.push('Wind is at least 55 mph') }
  else if (windMph >= 45 && loadLb > 30000) { wind = 'No Travel'; loadRules.push('45–54 mph wind with load above 30,000 lb') }
  else if (windMph >= 35 && loadLb > 40000) { wind = 'Severe'; loadRules.push('35–44 mph wind with load above 40,000 lb') }
  const components = { wind, rain, snow }
  const level = Object.values(components).reduce((worst, candidate) => RISK_SCORE[candidate] > RISK_SCORE[worst] ? candidate : worst, 'Low')
  return { level, score: RISK_SCORE[level], components, causes: Object.entries(components).filter(([, value]) => value === level).map(([name]) => name), loadRules }
}

function attachWeatherAndRank(data, forecasts) {
  const routes = data.routes.map(route => {
    const checkpoints = route.checkpoints.map(point => {
      const records = forecasts.get(checkpointKey(point)) || []
      const nearest = stamp => records.reduce((best, record) => Math.abs(record.time - stamp) < Math.abs(best.time - stamp) ? record : best, records[0])
      const arrivalStamp = new Date(point.arrivalTime).getTime() / 1000
      const weatherAt = nearest(arrivalStamp)
      const weather = { windMph: Number(weatherAt.wind.toFixed(1)), rainInHr: Number(weatherAt.rain.toFixed(3)), snowInHr: Number(weatherAt.snow.toFixed(2)), forecastTime: new Date(weatherAt.time * 1000).toISOString() }
      const risk = classifyWeather(weather.windMph, weather.rainInHr, weather.snowInHr, data.loadLb)
      const forecastSeries = Array.from({ length: 49 }, (_, hour) => {
        const frame = nearest(new Date(data.departure).getTime() / 1000 + hour * 3600)
        const frameRisk = classifyWeather(frame.wind, frame.rain, frame.snow, data.loadLb)
        return { hour, level: frameRisk.level, score: frameRisk.score, windMph: Number(frame.wind.toFixed(1)), rainInHr: Number(frame.rain.toFixed(3)), snowInHr: Number(frame.snow.toFixed(2)) }
      })
      return { ...point, weather, risk, forecastSeries }
    })
    const riskMiles = Object.fromEntries(RISK_LEVELS.map(level => [level, 0]))
    let weightedScore = 0, totalMiles = 0
    for (const point of checkpoints) {
      const span = Number(point.spanMiles || 0)
      riskMiles[point.risk.level] += span
      weightedScore += point.risk.score * span
      totalMiles += span
    }
    const averageRisk = totalMiles ? weightedScore / totalMiles : 0
    return { ...route, checkpoints, summary: { riskMiles: Object.fromEntries(Object.entries(riskMiles).map(([level, miles]) => [level, Number(miles.toFixed(1))])), averageRisk: Number(averageRisk.toFixed(2)), safeToTravel: riskMiles['No Travel'] === 0 }, recommended: false }
  })
  routes.sort((a, b) => a.summary.riskMiles['No Travel'] - b.summary.riskMiles['No Travel'] || a.summary.riskMiles.Severe - b.summary.riskMiles.Severe || a.summary.riskMiles.High - b.summary.riskMiles.High || a.summary.averageRisk - b.summary.averageRisk || a.durationSeconds - b.durationSeconds)
  routes.forEach((route, index) => { route.rank = index + 1 })
  const winner = routes.find(route => route.summary.safeToTravel)
  if (winner) { winner.recommended = true; winner.recommendationReason = 'Best safety-first result among routes without No Travel checkpoints.' }
  return { ...data, routes, routeCount: routes.length, recommendation: winner?.id || null, recommendationMessage: winner ? "Recommended using the assessment's safety-first route ranking." : 'No route is free from No Travel conditions. Do not travel until a safe route or updated forecast is available.' }
}

function MapViewport({ routes }) {
  const map = useMap()
  const key = routes.map(route => `${route.id}:${route.coordinates.length}:${route.coordinates[0]?.join(',')}:${route.coordinates.at(-1)?.join(',')}`).join('|')
  useEffect(() => {
    const coords = routes.flatMap(route => route.coordinates.map(([lon, lat]) => [lat, lon]))
    if (coords.length > 1) map.fitBounds(coords, { padding: [35, 35], maxZoom: 8 })
  }, [key])
  return null
}

function CheckpointMarker({ point, hour, active }) {
  const frame = point.forecastSeries?.[hour]
  const level = frame?.level || point.risk.level
  const color = LEVEL_COLORS[level]
  return <CircleMarker center={[point.lat, point.lon]} radius={active ? 6 : 4} pathOptions={{ color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.98 }}>
    <Popup className="spotter-popup"><div className="popup-kicker">Mile {point.mile}</div><strong className={`popup-level ${levelClass(level)}`}>{level}</strong><div className="popup-grid"><span><Wind size={13} /> {frame?.windMph ?? point.weather.windMph} mph</span><span><CloudDrizzle size={13} /> {frame?.rainInHr ?? point.weather.rainInHr} in/hr</span><span><CloudSnow size={13} /> {frame?.snowInHr ?? point.weather.snowInHr} in/hr</span><span><Clock3 size={13} /> ETA {formatDate(point.arrivalTime)}</span></div><div className="popup-foot">{point.risk.causes.join(', ') || 'Weather conditions'} drive the checkpoint risk.</div></Popup>
  </CircleMarker>
}

function RouteMap({ routes, selectedRoute, onSelect, hour }) {
  const focus = routes.find(route => route.id === selectedRoute) || routes[0]
  const center = focus?.coordinates?.length ? [focus.coordinates[0][1], focus.coordinates[0][0]] : [41.5, -93.5]
  return <MapContainer center={center} zoom={6} scrollWheelZoom className="map-canvas">
    <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
    <MapViewport routes={routes} />
    {routes.map((route, idx) => {
      const active = route.id === focus?.id
      const line = route.coordinates.map(([lon, lat]) => [lat, lon])
      return <Fragment key={route.id}>
        <Polyline positions={line} pathOptions={{ color: routesColors[idx % 3], weight: 3, opacity: active ? 0.38 : 0.27, dashArray: active ? undefined : '7 8' }} eventHandlers={{ click: () => onSelect(route.id) }} />
        {active && route.checkpoints.map(point => {
          const frame = point.forecastSeries?.[hour]
          const level = frame?.level || point.risk.level
          return <Polyline key={`${point.id}-heat`} positions={point.segmentCoordinates.map(([lon, lat]) => [lat, lon])} pathOptions={{ color: LEVEL_COLORS[level], weight: 6, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }} />
        })}
        {active && route.checkpoints.map(point => <CheckpointMarker key={point.id} point={point} hour={hour} active={active} />)}
      </Fragment>
    })}
  </MapContainer>
}

function RiskPill({ level }) { return <span className={`risk-pill ${levelClass(level)}`}><i />{level}</span> }

function routeRiskLevel(route) {
  const orderedLevels = ['No Travel', 'Severe', 'High', 'Moderate', 'Low']
  return orderedLevels.find(level => route.checkpoints?.some(point => point.risk?.level === level)) || 'Low'
}

function RouteCard({ route, index, active, onClick }) {
  const summary = route.summary
  return <button className={`route-card ${active ? 'active' : ''}`} onClick={onClick}>
    <div className="route-card-head"><span className="route-color" style={{ background: routesColors[index % 3] }} /><span className="route-card-title">{route.name}</span>{route.recommended && <span className="best-chip"><BadgeCheck size={13} /> Best fit</span>}<ChevronDown size={15} className="route-card-chevron" /></div>
    <div className="route-card-metrics"><strong>{formatDuration(route.durationSeconds)}</strong><span>·</span><span>{route.distanceMiles.toLocaleString()} mi</span></div>
    <div className="route-riskline"><span><i className="dot severe-dot" />{summary.riskMiles.Severe.toFixed(0)} severe mi</span><span><i className="dot high-dot" />{summary.riskMiles.High.toFixed(0)} high mi</span><RiskPill level={routeRiskLevel(route)} /></div>
    <div className="route-average">No Travel {summary.riskMiles['No Travel'].toFixed(0)} mi <span>·</span> Avg risk {summary.averageRisk.toFixed(2)} / 4</div>
  </button>
}

function App() {
  const [form, setForm] = useState({ origin: 'Minneapolis, MN', destination: 'Chicago, IL', departure: localDateTime(), loadLb: '38000', spacingMiles: '25' })
  const [data, setData] = useState(null)
  const [selectedRoute, setSelectedRoute] = useState(null)
  const [forecastHour, setForecastHour] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showAssumptions, setShowAssumptions] = useState(false)
  const [health, setHealth] = useState(null)

  useEffect(() => { fetch(`${API_BASE}/api/health`).then(r => r.json()).then(setHealth).catch(() => setHealth({ status: 'offline' })) }, [])
  const routes = data?.routes || []
  const active = routes.find(route => route.id === selectedRoute) || routes[0]
  const frameLabel = forecastHour === 0 ? 'Departure' : `+${forecastHour} hours`

  const onChange = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }))
  const swapPlaces = () => setForm(current => ({ ...current, origin: current.destination, destination: current.origin }))
  async function submit(event) {
    event.preventDefault()
    setBusy(true); setError(''); setData(null)
    try {
      const departure = new Date(form.departure)
      const payload = { ...form, departure: departure.toISOString(), loadLb: Number(form.loadLb), spacingMiles: Number(form.spacingMiles) }
      const [originLocation, destinationLocation] = await Promise.all([geocodeLocation(form.origin), geocodeLocation(form.destination)])
      const response = await fetch(`${API_BASE}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, originLocation, destinationLocation }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not analyze this trip.')
      const forecasts = await fetchCheckpointWeather(result.routes, result.departure)
      const analyzed = attachWeatherAndRank({ ...result, loadLb: payload.loadLb }, forecasts)
      setData(analyzed); setSelectedRoute(analyzed.recommendation || analyzed.routes[0]?.id); setForecastHour(0)
    } catch (err) { setError(err.message || 'The routing service is not available. Check the backend and try again.') }
    finally { setBusy(false) }
  }

  const checkpointRows = active?.checkpoints || []
  const expectedHour = active && data ? Math.min(48, Math.max(0, Math.round((new Date(active.checkpoints.at(-1).arrivalTime) - new Date(data.departure)) / 3600000))) : 0

  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#top" aria-label="Spotter home"><span className="brand-mark"><i /><i /><i /></span><span>spotter</span><em>ROUTE INTELLIGENCE</em></a>
      <div className="topbar-right"><span className="live-indicator"><i className={health?.status === 'ok' ? 'online' : ''} />{health?.status === 'ok' ? 'Road routing connected' : health?.status === 'offline' ? 'Service offline' : 'Connecting to services'}</span><div className="user-avatar">JD</div></div>
    </header>
    <main id="top">
      <section className="intro-row"><div><div className="eyebrow"><span /> WEATHER-AWARE TRUCK ROUTING</div><h1>Make the safer call.</h1><p>Compare routes against the weather your truck will actually meet along the way.</p></div><div className="intro-note"><div className="note-icon"><ShieldCheck size={18} /></div><span>Safety score is based on<br /><strong>arrival-time forecasts</strong></span></div></section>

      <section className="workspace">
        <aside className="sidebar">
          <div className="panel-head"><div><span className="step-label">TRIP PLANNER <b>01</b></span><h2>Plan your trip</h2></div><div className="planner-icon"><Route size={18} /></div></div>
          <form onSubmit={submit} className="trip-form">
            <label className="field-label">ORIGIN</label><div className="location-input"><MapPin size={17} className="origin-pin"/><input name="origin" value={form.origin} onChange={onChange} placeholder="City, state or ZIP" required minLength="2" /></div>
            <button type="button" className="swap-btn" aria-label="Swap origin and destination" onClick={swapPlaces}><ArrowDownUp size={15} /></button>
            <label className="field-label destination-label">DESTINATION</label><div className="location-input"><MapPin size={17} className="destination-pin"/><input name="destination" value={form.destination} onChange={onChange} placeholder="City, state or ZIP" required minLength="2" /></div>
            <div className="form-divider" />
            <label className="field-label" htmlFor="departure">DEPARTURE</label><div className="standard-input"><CalendarDays size={16}/><input id="departure" name="departure" type="datetime-local" value={form.departure} onChange={onChange} required /></div>
            <div className="two-fields"><div><label className="field-label" htmlFor="loadLb">LOAD WEIGHT</label><div className="standard-input"><Truck size={16}/><input id="loadLb" name="loadLb" type="number" min="1" max="100000" value={form.loadLb} onChange={onChange} required/><span className="unit">lb</span></div></div>
              <div><label className="field-label" htmlFor="spacingMiles">CHECKPOINTS</label><div className="select-wrap"><select id="spacingMiles" name="spacingMiles" value={form.spacingMiles} onChange={onChange}><option value="10">Every 10 mi</option><option value="25">Every 25 mi</option><option value="50">Every 50 mi</option></select><ChevronDown size={14}/></div></div></div>
            {error && <div className="error-box"><X size={15}/>{error}</div>}
            <button className="submit-btn" type="submit" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={17}/> Analyzing trip…</> : <>Find safer routes <ArrowRight size={17}/></>}</button>
            <div className="form-footnote"><Info size={13}/> Weather is checked at each checkpoint's estimated arrival time.</div>
          </form>
          {routes.length > 0 && <div className="route-list"><div className="route-list-heading"><span>ROAD ROUTES <b>{String(routes.length).padStart(2, '0')}</b></span><span>RANKED BY SAFETY <ShieldCheck size={13}/></span></div>{data.routeCount < 3 && <div className="route-provider-note" role="status"><Info size={13}/> The provider returned {data.routeCount} of the 3 route options this app targets for this trip.</div>}{routes.map((route, index) => <RouteCard key={route.id} route={route} index={index} active={route.id === active?.id} onClick={() => setSelectedRoute(route.id)} />)}</div>}
          {!routes.length && <div className="planner-steps"><div className="mini-step"><span>1</span><div><strong>Up to 3 route options</strong><small>Only routes returned by the provider</small></div><Check size={15}/></div><div className="mini-step"><span>2</span><div><strong>Forecast at every checkpoint</strong><small>Weather matched to truck arrival</small></div><Check size={15}/></div><div className="mini-step"><span>3</span><div><strong>Safety-first recommendation</strong><small>Load-aware risk scoring</small></div><Check size={15}/></div></div>}
        </aside>

        <section className="map-panel">
          <div className="map-header"><div><span className="map-overline"><span className="map-live-dot" /> ROUTE WEATHER MAP</span><h2>{active ? <>{active.name} <span className="map-dash">/</span> <span className="map-muted">{active.distanceMiles.toLocaleString()} mi</span></> : 'Your route at a glance'}</h2></div><div className="map-header-actions"><span className="provider-chip"><Layers3 size={14}/>{data ? `${data.routingSource} · ${data.weatherSource}` : 'Truck routing · weather forecast'}</span><button className={`assumptions-btn ${showAssumptions ? 'selected' : ''}`} onClick={() => setShowAssumptions(v => !v)}><Info size={14}/><span>How it works</span></button></div></div>
          {showAssumptions && <div className="assumption-box"><button onClick={() => setShowAssumptions(false)} aria-label="Close assumptions"><X size={14}/></button><strong>Assessment logic</strong><ul>{(data?.assumptions || ['Wind, rain and snow use the brief’s thresholds; the most severe checkpoint condition applies.', 'The driver’s load activates the additional wind restrictions.', 'Routes rank by Severe miles, High miles, average risk, then travel time.']).map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
          <div className="map-wrap">
            {routes.length ? <RouteMap routes={routes} selectedRoute={active?.id} onSelect={setSelectedRoute} hour={forecastHour} /> : <div className="map-empty"><div className="empty-map-lines"><span/><span/><span/><span/><div className="empty-route"><i/><i/></div></div><div className="empty-map-copy"><span className="empty-icon"><Compass size={21}/></span><strong>Your trip starts here</strong><span>Enter a route to see live conditions<br/>and safety checkpoints on the map.</span></div><div className="map-place-pill"><Navigation size={13}/> WEATHER & ROUTE OVERLAY</div></div>}
            <div className="map-zoom-label"><span className="map-dot-green"/> LOW <span className="map-dot-yellow"/> MODERATE <span className="map-dot-orange"/> HIGH <span className="map-dot-red"/> SEVERE <span className="map-dot-maroon"/> NO TRAVEL</div>
            {routes.length > 0 && <div className="map-route-key">{routes.map((route, i) => <button key={route.id} onClick={() => setSelectedRoute(route.id)} className={route.id === active.id ? 'chosen' : ''}><i style={{ background: routesColors[i % 3] }}/>{route.name}</button>)}</div>}
            <div className="map-corner"><span>WEATHER CONDITIONS</span><strong>{frameLabel.toUpperCase()}</strong><small>Forecast after departure</small></div>
          </div>
          {routes.length > 0 && <div className="forecast-control"><div className="forecast-heading"><div><span className="forecast-icon"><Cloud size={17}/></span><span><strong>Corridor forecast</strong><small>{formatDate(data.departure)} <ArrowRight size={12}/> {frameLabel} after departure</small></span></div><span className="forecast-value">{String(Math.floor(forecastHour)).padStart(2, '0')}<small>h</small></span></div><div className="range-wrap"><div className="range-ticks"><span>DEPARTURE</span><span>+12H</span><span>+24H</span><span>+36H</span><span>+48H</span></div><input aria-label="Forecast hour after departure" type="range" min="0" max="48" step="1" value={forecastHour} onChange={e => setForecastHour(Number(e.target.value))} style={{ '--range-progress': `${forecastHour / 48 * 100}%` }}/></div><div className="forecast-foot"><span><Clock3 size={12}/> Heatmap shows checkpoint conditions for the selected forecast hour.</span><button onClick={() => setForecastHour(expectedHour)}><Cloud size={12}/> Jump to route ETA</button></div></div>}
          {!routes.length && <div className="map-feature-row"><div><span><Route size={16}/></span><strong>Truck road routes</strong><small>Retrieved from a routing API</small></div><div><span><Cloud size={16}/></span><strong>0–48 hr forecast</strong><small>Weather along your corridor</small></div><div><span><Gauge size={16}/></span><strong>Load-aware scoring</strong><small>Risk matched to payload</small></div></div>}
        </section>
      </section>

      {routes.length > 0 && <section className="detail-section"><div className="detail-heading"><div><div className="eyebrow compact"><span/> CHECKPOINT BREAKDOWN</div><h2>{active?.name} weather checkpoints <span>{checkpointRows.length} points</span></h2></div><div className="detail-caption"><span className="table-dot"/> Showing risk at checkpoint arrival time</div></div>
        {!data.recommendation && <div className="no-safe-banner"><ShieldAlert size={17}/><span><strong>No safe route found.</strong> {data.recommendationMessage}</span></div>}
        <div className="table-scroll"><table><thead><tr><th>CHECKPOINT</th><th>EST. ARRIVAL</th><th><Wind size={13}/> WIND</th><th><CloudDrizzle size={13}/> RAIN</th><th><CloudSnow size={13}/> SNOW</th><th>RISK LEVEL</th></tr></thead><tbody>{checkpointRows.map(point => <tr key={point.id}><td><span className="mile-marker"><MapPin size={13}/> Mile {point.mile}</span></td><td>{formatDate(point.arrivalTime)}</td><td>{point.weather.windMph} <small>mph</small></td><td>{point.weather.rainInHr.toFixed(2)} <small>in/hr</small></td><td>{point.weather.snowInHr.toFixed(2)} <small>in/hr</small></td><td><RiskPill level={point.risk.level}/></td></tr>)}</tbody></table></div>
        <div className="details-footer"><span><Info size={13}/> Risk is the highest classification across wind, rain and snow after load rules.</span><button onClick={() => setShowAssumptions(true)}>See scoring assumptions <ArrowRight size={13}/></button></div>
      </section>}
      <footer className="page-footer"><span>SPOTTER <i>·</i> WEATHER-AWARE ROUTING</span><span>Provider ETAs are estimates; verify current road and weather conditions before dispatch.</span></footer>
    </main>
  </div>
}

export default App
