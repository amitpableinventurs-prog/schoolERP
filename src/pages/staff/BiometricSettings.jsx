import { useState } from 'react'
import { LocateFixed, MapPin, Plus, Save, Trash2 } from 'lucide-react'
import { api } from '../../lib/api.js'
import { Async, Field, PageHead, useAction, useApi, useToast } from '../../components/ui.jsx'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Kathmandu', 'Asia/Dhaka', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC']

function SettingsForm({ initial, onSaved }) {
  const [s, setS] = useState(initial)
  const [run, busy] = useAction()
  const toast = useToast()
  const set = (patch) => setS({ ...s, ...patch })
  const setShift = (i, patch) => set({ shifts: s.shifts.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const setPlace = (i, patch) => set({ locations: s.locations.map((x, j) => (j === i ? { ...x, ...patch } : x)) })

  const here = (i) => {
    if (!navigator.geolocation) return toast('This browser cannot share its location.', 'error')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPlace(i, { lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) })
        toast(`Location taken (±${Math.round(pos.coords.accuracy)} m). Save to keep it.`)
      },
      (e) => toast(e.code === 1 ? 'Location permission was denied.' : 'Could not get the location. Try again outdoors.', 'error'),
      { enableHighAccuracy: true, timeout: 20_000 },
    )
  }

  const save = async (e) => {
    e.preventDefault()
    const r = await run(() => api.put('/biometric/settings', s), 'Settings saved.')
    if (r) onSaved(r.settings)
  }

  return (
    <form className="stack" onSubmit={save}>
      <div className="card">
        <div className="card-head"><h2>Shifts</h2><button type="button" className="btn btn-sm" onClick={() => set({ shifts: [...s.shifts, { id: '', name: `Shift ${s.shifts.length + 1}`, start: '09:00', end: '17:00', graceMinutes: 10, halfDayAfter: '', fullDayHours: 0 }] })}><Plus size={13} /> Add shift</button></div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Start</th><th>End</th><th title="Arriving within this many minutes after the start is not late">Grace (min)</th><th title="Arriving after this time = half day. Blank = never">Half day if in after</th><th title="Fewer hours between first and last punch = half day. 0 = no rule">Min. hours for full day</th><th /></tr></thead>
            <tbody>{s.shifts.map((sh, i) => (
              <tr key={sh.id || `new-${i}`}>
                <td><input className="input" value={sh.name} onChange={(e) => setShift(i, { name: e.target.value })} required style={{ minWidth: 120 }} />{i === 0 && <div className="cell-sub">Default for everyone</div>}</td>
                <td><input className="input" type="time" value={sh.start} onChange={(e) => setShift(i, { start: e.target.value })} required /></td>
                <td><input className="input" type="time" value={sh.end} onChange={(e) => setShift(i, { end: e.target.value })} required /></td>
                <td><input className="input" type="number" min="0" max="240" value={sh.graceMinutes} onChange={(e) => setShift(i, { graceMinutes: e.target.value })} style={{ width: 80 }} /></td>
                <td><input className="input" type="time" value={sh.halfDayAfter || ''} onChange={(e) => setShift(i, { halfDayAfter: e.target.value })} /></td>
                <td><input className="input" type="number" min="0" max="24" step="0.5" value={sh.fullDayHours} onChange={(e) => setShift(i, { fullDayHours: e.target.value })} style={{ width: 80 }} /></td>
                <td>{s.shifts.length > 1 && <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => set({ shifts: s.shifts.filter((_, j) => j !== i) })} aria-label={`Remove ${sh.name}`}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="card-pad small muted">Give staff a shift under Enrolment. Staff without one follow the first shift. Night shifts that cross midnight are not supported.</div>
      </div>

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card card-pad stack">
          <h2>Working days &amp; rules</h2>
          <Field label="Weekly off">
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              {DAYS.map((d, n) => (
                <label key={d} className="check"><input type="checkbox" checked={s.weeklyOff.includes(n)} onChange={(e) => set({ weeklyOff: e.target.checked ? [...s.weeklyOff, n] : s.weeklyOff.filter((x) => x !== n) })} /> {d.slice(0, 3)}</label>
              ))}
            </div>
          </Field>
          <p className="small muted" style={{ margin: 0 }}>Holidays come from the Academic Calendar (events of type &quot;Holiday&quot; for everyone or staff).</p>
          <Field label="Late marks that cost half a day" hint="e.g. 3 = every 3 late arrivals in a month deduct ½ day in payroll. 0 = no deduction">
            <input className="input" type="number" min="0" max="31" value={s.latesPerHalfDay} onChange={(e) => set({ latesPerHalfDay: e.target.value })} />
          </Field>
          <Field label="Ignore repeat punches within (minutes)" hint="A second scan by the same person this soon is ignored">
            <input className="input" type="number" min="0" max="60" value={s.duplicateMinutes} onChange={(e) => set({ duplicateMinutes: e.target.value })} />
          </Field>
          <Field label="Time zone">
            <select className="select" value={s.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
              {[...new Set([s.timeZone, ...ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </Field>
          <label className="check"><input type="checkbox" checked={s.studentMarksPresent} onChange={(e) => set({ studentMarksPresent: e.target.checked })} /> A student&apos;s first punch marks them present in the class register</label>
        </div>

        <div className="card card-pad stack">
          <h2>Face kiosk</h2>
          <Field label={`Match strictness: ${Number(s.faceThreshold).toFixed(2)}`} hint="Lower = stricter (fewer wrong matches, more “try again”). 0.45–0.55 suits most kiosks">
            <input type="range" min="0.35" max="0.6" step="0.01" value={s.faceThreshold} onChange={(e) => set({ faceThreshold: Number(e.target.value) })} />
          </Field>
          <label className="check"><input type="checkbox" checked={s.faceLiveness} onChange={(e) => set({ faceLiveness: e.target.checked })} /> Ask for a blink before punching (stops printed photos)</label>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Phone punches (fingerprint / face unlock)</h2>
          <label className="check"><input type="checkbox" checked={s.phonePunch} onChange={(e) => set({ phonePunch: e.target.checked })} /> Allowed</label>
        </div>
        <div className="card-pad stack">
          <p className="small text-2" style={{ margin: 0 }}>Staff punch from <strong>My Attendance</strong> on their own phone. The phone&apos;s fingerprint / face lock confirms it is them; the location below confirms they are on campus. Each staff member registers {s.phonesPerStaff === 1 ? 'one phone' : `up to ${s.phonesPerStaff} phones`}; the office can reset it.</p>
          <Field label="Phones per staff member">
            <select className="select" value={s.phonesPerStaff} onChange={(e) => set({ phonesPerStaff: Number(e.target.value) })} style={{ maxWidth: 120 }}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Field>
          <div className="row between"><strong>Campus locations</strong><button type="button" className="btn btn-sm" onClick={() => set({ locations: [...s.locations, { name: s.locations.length ? `Campus ${s.locations.length + 1}` : 'Main campus', lat: '', lng: '', radius: 150 }] })}><Plus size={13} /> Add location</button></div>
          {s.locations.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Name</th><th>Latitude</th><th>Longitude</th><th>Radius (m)</th><th /></tr></thead>
                <tbody>{s.locations.map((l, i) => (
                  <tr key={i}>
                    <td><input className="input" value={l.name} onChange={(e) => setPlace(i, { name: e.target.value })} /></td>
                    <td><input className="input mono" value={l.lat} onChange={(e) => setPlace(i, { lat: e.target.value })} inputMode="decimal" style={{ width: 120 }} /></td>
                    <td><input className="input mono" value={l.lng} onChange={(e) => setPlace(i, { lng: e.target.value })} inputMode="decimal" style={{ width: 120 }} /></td>
                    <td><input className="input" type="number" min="20" max="5000" value={l.radius} onChange={(e) => setPlace(i, { radius: e.target.value })} style={{ width: 90 }} /></td>
                    <td className="nowrap">
                      <button type="button" className="btn btn-sm" onClick={() => here(i)} title="Use this device's current location"><LocateFixed size={13} /> Here</button>
                      {l.lat && l.lng ? <a className="btn btn-ghost btn-icon btn-sm" href={`https://www.google.com/maps?q=${l.lat},${l.lng}`} target="_blank" rel="noreferrer" aria-label="Open in Google Maps"><MapPin size={14} /></a> : null}
                      <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => set({ locations: s.locations.filter((_, j) => j !== i) })} aria-label="Remove location"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <div className="alert alert-info small">No campus location set: phone punches are accepted from anywhere. Stand on campus and press &quot;Add location&quot; → &quot;Here&quot;.</div>}
          <p className="small muted" style={{ margin: 0 }}>Tip: 100–200 m covers most campuses (phone GPS is often 20–50 m off indoors). Drivers / field staff can be allowed to punch anywhere under Enrolment.</p>
        </div>
      </div>

      <div><button className="btn btn-primary" disabled={busy}><Save size={14} /> Save settings</button></div>
    </form>
  )
}

export default function BiometricSettings() {
  const state = useApi('/biometric/settings')
  return (
    <>
      <PageHead title="Shifts & Rules" subtitle="Shift timings, late and half-day rules, weekly off, face kiosk and phone punch settings." />
      <Async state={state}>{(d) => <SettingsForm key={state.version} initial={d.settings} onSaved={() => state.reload()} />}</Async>
    </>
  )
}
