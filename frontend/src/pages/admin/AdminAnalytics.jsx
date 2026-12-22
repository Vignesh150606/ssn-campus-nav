import { useEffect, useState } from 'react'
import { adminFetch } from './adminShared'

const RANGES = [7, 30, 90]

function Figures({ totals }) {
  const items = [
    ['Searches', totals.searches],
    ['Searches with no result', totals.no_result_searches],
    ['Route requests', totals.route_requests],
    ['Reroutes', totals.reroutes],
    ['Trips started', totals.trips_started],
    ['Trips completed', totals.trips_completed],
    ['Trips cancelled', totals.trips_cancelled],
    ['Success rate', totals.navigation_success_rate != null ? `${Math.round(totals.navigation_success_rate * 100)}%` : '-'],
    ['Average trip distance', totals.avg_trip_distance_m != null ? `${Math.round(totals.avg_trip_distance_m)} m` : '-'],
    ['Average trip time', totals.avg_trip_duration_s != null ? `${Math.round(totals.avg_trip_duration_s / 60)} min` : '-'],
    ['Average GPS accuracy', totals.avg_gps_accuracy_m != null ? `${Math.round(totals.avg_gps_accuracy_m)} m` : '-'],
    ['Event page views', totals.event_page_views],
    ['Offline sessions', totals.offline_sessions],
  ]
  return (
    <dl className="staff-figures">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '-'}</dd>
        </div>
      ))}
    </dl>
  )
}

function TopList({ title, rows, emptyLabel = 'No data yet.' }) {
  return (
    <div className="staff-group">
      <h3>{title}</h3>
      {(!rows || rows.length === 0) && <p className="staff-empty">{emptyLabel}</p>}
      {rows?.map((r) => (
        <div key={r.key} className="staff-row">
          <div>{r.key}</div>
          <strong>{r.count}</strong>
        </div>
      ))}
    </div>
  )
}

function UsageChart({ title, rows }) {
  const max = Math.max(1, ...(rows || []).map((r) => r.count))
  const summary = rows?.length
    ? `${title}: ${rows.map((r) => `${r.period} ${r.count}`).join(', ')}`
    : `${title}: no data`
  return (
    <div className="staff-group">
      <h3>{title}</h3>
      {(!rows || rows.length === 0) && <p className="staff-empty">No data yet.</p>}
      <div role="img" aria-label={summary} style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 90 }}>
        {rows?.map((r) => (
          <div key={r.period} title={`${r.period}: ${r.count}`} style={{ flex: 1, display: 'flex', alignItems: 'flex-end', height: '100%' }}>
            <div style={{ width: '100%', background: 'var(--action)', height: `${Math.max(3, (r.count / max) * 100)}%` }} />
          </div>
        ))}
      </div>
    </div>
  )
}

export default function AdminAnalytics({ token }) {
  const [days, setDays] = useState(30)
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true); setError(null)
    adminFetch(`/api/admin/analytics/summary?days=${days}`, 'GET', null, token)
      .then((d) => { if (!cancelled) setData(d) })
      .catch((e) => { if (!cancelled) setError(e.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [days, token])

  return (
    <section className="staff-panel is-wide">
      <h2>Analytics</h2>
      <p className="staff-lede">Anonymous totals only. No names, devices or accounts are recorded.</p>

      <div className="staff-actions" role="group" aria-label="Period">
        {RANGES.map((d) => (
          <button
            key={d}
            type="button"
            className={`staff-button${days === d ? ' is-primary' : ''}`}
            aria-pressed={days === d}
            onClick={() => setDays(d)}
          >
            {d} days
          </button>
        ))}
      </div>

      {loading && <p className="staff-empty">Loading analytics…</p>}
      {error && <p className="staff-note" role="alert">{error}</p>}

      {data && (
        <>
          <Figures totals={data.totals} />

          <div className="staff-group">
            <h3>Usage over time</h3>
            <UsageChart title="Daily trips started" rows={data.daily_usage} />
            <UsageChart title="Weekly trips started" rows={data.weekly_usage} />
            <UsageChart title="Monthly trips started" rows={data.monthly_usage} />
          </div>

          <div className="staff-group">
            <h3>Top lists</h3>
            <TopList title="Top searches" rows={data.top_searched} />
            <TopList title="Searches with no results" rows={data.no_result_search_terms} />
            <TopList title="Top destinations" rows={data.top_destinations} />
            <TopList title="Most common starting points" rows={data.top_starting_points} />
            <TopList title="Most rerouted destinations" rows={data.most_rerouted_destinations} />
            <TopList title="Most cancelled routes" rows={data.most_cancelled_destinations} />
            <TopList title="Most viewed events" rows={data.most_viewed_events} />
            <TopList title="Weak GPS signal spots" rows={data.gps_weak_signal_zones} emptyLabel="No weak-signal samples yet." />
          </div>
        </>
      )}
    </section>
  )
}
