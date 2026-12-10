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
      const response = await fetch(`${API_BASE}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not analyze this trip.')
      setData(result); setSelectedRoute(result.recommendation || result.routes[0]?.id); setForecastHour(0)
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
