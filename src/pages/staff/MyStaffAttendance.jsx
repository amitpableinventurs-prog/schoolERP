import { useEffect, useState } from 'react'
import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { CircleCheck, Fingerprint, LogIn, LogOut, MapPin, Smartphone, TriangleAlert } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { fmtDate, monthName, weekday } from '../../lib/format.js'
import { Async, Empty, PageHead, StatTile, useApi } from '../../components/ui.jsx'
import { CODE_LABEL, SourceBadge, StaffCode } from '../../components/BiometricBits.jsx'

function deviceName() {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return (ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build|\))/)?.[1] || 'Android phone').trim().slice(0, 40)
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/Mac/.test(ua)) return 'Mac'
  return 'Phone'
}

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot share its location.'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      (e) => reject(new Error(e.code === 1 ? 'Location permission was denied. Allow location for this site in the browser settings, then try again.' : 'Could not get your location. Turn on GPS / location and try again.')),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    )
  })
}

// WebAuthn errors in plain words.
function explain(error) {
  if (error?.name === 'NotAllowedError') return 'Cancelled, or the fingerprint / face check did not finish. Please try again.'
  if (error?.name === 'InvalidStateError') return 'This phone is already registered.'
  if (error?.name === 'SecurityError') return 'Fingerprint punches need the https:// address of this site.'
  return error?.message || 'Something went wrong.'
}

function PhonePunch({ data, onDone }) {
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState(null)
  const [platform, setPlatform] = useState(null)
  const phone = data.phone
  const registered = phone.registered.length > 0
  const nextIsIn = data.today.punches.length === 0

  useEffect(() => { platformAuthenticatorIsAvailable().then(setPlatform, () => setPlatform(false)) }, [])

  if (!phone.enabled) return <div className="alert alert-info">Phone punches are switched off. Please use the attendance machine or face kiosk.</div>
  if (!window.isSecureContext || !browserSupportsWebAuthn()) {
    return <div className="alert alert-error">This browser cannot use the phone&apos;s fingerprint here. Open this page in Chrome (Android) or Safari (iPhone) on the https:// address of the portal.</div>
  }

  const register = async () => {
    setBusy('register')
    setResult(null)
    try {
      const { options, token } = await api.post('/my-attendance/phone/options')
      const response = await startRegistration({ optionsJSON: options })
      await api.post('/my-attendance/phone/register', { token, response, name: deviceName() })
      setResult({ ok: true, text: 'This phone is registered. You can punch in and out with its fingerprint / face lock now.' })
      onDone()
    } catch (e) {
      setResult({ ok: false, text: explain(e) })
    } finally {
      setBusy('')
    }
  }

  const punch = async () => {
    setBusy('punch')
    setResult(null)
    try {
      let pos = {}
      try {
        pos = await getPosition()
      } catch (e) {
        if (phone.geofence) throw e
      }
      const { options, token } = await api.post('/my-attendance/punch/options', pos)
      const response = await startAuthentication({ optionsJSON: options })
      const r = await api.post('/my-attendance/punch', { token, response, ...pos })
      setResult({ ok: true, text: r.duplicate ? `Already punched at ${r.time}.` : `Punched ${r.kind === 'out' ? 'out' : 'in'} at ${r.time}${r.place ? ` · ${r.place}` : ''}${r.kind === 'in' && r.day?.lateMinutes ? ` · late by ${r.day.lateMinutes} min` : ''}.` })
      onDone()
    } catch (e) {
      setResult({ ok: false, text: explain(e) })
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="card card-pad stack bio-punch">
      {registered ? (
        <>
          <button className={`btn btn-primary driver-big ${nextIsIn ? '' : 'out'}`} onClick={punch} disabled={Boolean(busy)}>
            {nextIsIn ? <LogIn size={22} /> : <LogOut size={22} />} {busy === 'punch' ? 'Checking…' : nextIsIn ? 'Punch in' : 'Punch out'}
          </button>
          <p className="small text-2" style={{ margin: 0 }}>
            <Fingerprint size={13} /> Uses this phone&apos;s fingerprint / face lock{phone.geofence ? <> and your location (must be at {phone.places.join(' / ')})</> : ''}. Punch again when you leave; the last punch of the day counts as out.
          </p>
        </>
      ) : (
        <>
          <h2 className="row" style={{ gap: 8 }}><Smartphone size={18} /> Set up phone punching</h2>
          <p className="small text-2" style={{ margin: 0 }}>Register <strong>your own phone</strong> once. After that you punch in and out with its fingerprint or face lock. {phone.canAdd ? '' : 'You already have a phone registered; ask the office to reset it.'}</p>
          {platform === false && <div className="alert alert-error small">This device has no fingerprint / face lock set up. Turn on a screen lock with fingerprint or face in the phone&apos;s settings first.</div>}
          <button className="btn btn-primary driver-big" onClick={register} disabled={Boolean(busy) || !phone.canAdd}><Fingerprint size={22} /> {busy === 'register' ? 'Waiting for fingerprint…' : 'Register this phone'}</button>
        </>
      )}
      {result && <div className={`alert ${result.ok ? 'alert-info' : 'alert-error'} row`} style={{ gap: 8 }}>{result.ok ? <CircleCheck size={16} /> : <TriangleAlert size={16} />} {result.text}</div>}
      {registered && <div className="small muted">Registered: {phone.registered.map((p) => `${p.name} (since ${fmtDate(p.createdAt.slice(0, 10))})`).join(', ')}</div>}
    </div>
  )
}

export default function MyStaffAttendance() {
  const [month, setMonth] = useState('')
  const state = useApi(`/my-attendance${qs({ month })}`)
  return (
    <>
      <PageHead title="My Attendance" subtitle="Punch in / out from your phone and see your attendance." />
      <Async state={state}>{(d) => (!d.linked ? (
        <Empty text="Your login is not linked to a staff record yet, so there is no attendance to show. Ask the office to link it." icon={Fingerprint} />
      ) : (
        <div className="stack">
          <div className="grid grid-2" style={{ alignItems: 'start' }}>
            <div className="card card-pad stack">
              <div className="row between">
                <div><h2 style={{ margin: 0 }}>Today</h2><div className="small muted">{fmtDate(d.now.date)} · {d.shift.name} shift {d.shift.start}–{d.shift.end}</div></div>
                <StaffCode code={d.today.code} />
              </div>
              {d.today.punches.length ? (
                <div className="stack" style={{ gap: 6 }}>
                  {d.today.punches.map((p, i) => (
                    <div key={i} className="row between">
                      <span className="row" style={{ gap: 8 }}>{i === 0 ? <LogIn size={15} /> : <LogOut size={15} />}<strong className="mono">{p.time}</strong> <span className="muted small">{i === 0 ? 'in' : i === d.today.punches.length - 1 ? 'out' : ''}</span></span>
                      <SourceBadge source={p.source} />
                    </div>
                  ))}
                </div>
              ) : <p className="small muted" style={{ margin: 0 }}>No punch yet today.</p>}
              {d.staff.bioId && <div className="small muted">Your machine ID: <strong className="mono">{d.staff.bioId}</strong>{d.face ? ' · face enrolled for the kiosk' : ''}</div>}
            </div>
            <PhonePunch data={d} onDone={state.reload} />
          </div>

          <div className="grid grid-4">
            <StatTile label="Present" value={d.row.totals.P} tone="good" />
            <StatTile label="Half days" value={d.row.totals.HD} />
            <StatTile label="Absent" value={d.row.totals.A} tone={d.row.totals.A ? 'bad' : undefined} />
            <StatTile label="Late" value={d.row.totals.late} foot={d.row.totals.lateMinutes ? `${d.row.totals.lateMinutes} min in total` : undefined} />
          </div>

          <div className="card">
            <div className="card-head">
              <h2>{monthName(d.month)}</h2>
              <input className="input" type="month" value={d.month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" style={{ width: 'auto' }} />
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Late</th></tr></thead>
                <tbody>{d.dates.filter((x) => x <= d.now.date).reverse().map((x) => {
                  const day = d.row.days[x]
                  return (
                    <tr key={x}>
                      <td>{fmtDate(x)} <span className="muted small">{weekday(x)}</span></td>
                      <td>{day.code ? <StaffCode code={day.code} /> : <span className="muted small">{x === d.now.date ? 'Today' : '—'}</span>}{day.manual && <span className="muted small"> (by office)</span>}</td>
                      <td className="mono">{day.in || '—'}</td>
                      <td className="mono">{day.out || '—'}</td>
                      <td>{day.late ? <span style={{ color: 'var(--bad-text)' }}>{day.late} min</span> : ''}</td>
                    </tr>
                  )
                })}</tbody>
              </table>
            </div>
          </div>
          <p className="small muted"><MapPin size={12} /> {CODE_LABEL.H} and {CODE_LABEL.WO.toLowerCase()} days are not counted as absent.</p>
        </div>
      ))}</Async>
    </>
  )
}
