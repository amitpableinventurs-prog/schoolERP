import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Clock, Cpu, Fingerprint, GraduationCap, RefreshCw, ScanFace, Smartphone, UserCheck, UserX } from 'lucide-react'
import { qs } from '../../lib/api.js'
import { fmtDate } from '../../lib/format.js'
import { Async, Badge, Empty, PageHead, StatTile, useApi } from '../../components/ui.jsx'
import { SourceBadge, StaffCode } from '../../components/BiometricBits.jsx'

// Live view of today's punches: staff in / late / absent, students punched, machine status.
export default function BiometricToday() {
  const [date, setDate] = useState('')
  const state = useApi(`/biometric/today${qs({ date })}`)
  const isToday = !date || date === state.data?.now?.date

  // Refresh every 20 s while looking at today.
  const { reload } = state
  useEffect(() => {
    if (!isToday) return undefined
    const timer = setInterval(reload, 20_000)
    return () => clearInterval(timer)
  }, [isToday, reload])

  return (
    <>
      <PageHead title="Biometric Attendance" subtitle="Punches from attendance machines, the face kiosk and staff phones, as they happen.">
        <input className="input" type="date" value={date || state.data?.date || ''} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
        <button className="btn" onClick={reload} disabled={state.loading}><RefreshCw size={14} /> Refresh</button>
      </PageHead>
      <Async state={state}>{(d) => (
        <>
          {!d.devices.length && (
            <div className="alert alert-info mb">
              No machine or kiosk yet. <Link to="/biometric/devices">Add an eSSL / ZKTeco machine or a face kiosk</Link>, give everyone a machine ID under <Link to="/biometric/people">Enrolment</Link>, and staff can also punch from their phones under <Link to="/my-attendance">My Attendance</Link>.
            </div>
          )}
          <div className="grid grid-4 mb">
            <StatTile icon={UserCheck} label="Staff present" value={`${d.staff.P + d.staff.HD} / ${d.staff.tracked}`} foot={d.staff.HD ? `${d.staff.HD} half day` : d.staff.L ? `${d.staff.L} on leave` : 'Full days'} tone="good" />
            <StatTile icon={Clock} label="Late today" value={d.staff.late} foot="After shift start + grace" tone={d.staff.late ? 'bad' : undefined} />
            <StatTile icon={UserX} label={isToday ? 'Absent / not in yet' : 'Absent'} value={isToday ? `${d.staff.A} / ${d.staff.waiting}` : d.staff.A} foot={d.staff.L ? `${d.staff.L} on leave` : `${d.staff.total - d.staff.tracked} staff not using biometrics`} tone={d.staff.A ? 'bad' : undefined} />
            <StatTile icon={GraduationCap} label="Students punched" value={d.students.punched} foot={`${d.students.enrolled} enrolled`} tone="ai" />
          </div>
          <div className="grid grid-2" style={{ alignItems: 'start' }}>
            <div className="card">
              <div className="card-head"><h2>Latest punches · {fmtDate(d.date)}</h2>{isToday && <span className="small muted"><span className="bio-live" /> live</span>}</div>
              {d.recent.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Time</th><th>Who</th><th>How</th></tr></thead>
                    <tbody>{d.recent.map((p) => (
                      <tr key={p._id}>
                        <td className="mono">{p.time.slice(0, 5)}</td>
                        <td>
                          <div className="cell-title">{p.staff?.name || p.student?.name || <span className="muted">Unknown ID {p.bioId}</span>}</div>
                          <div className="cell-sub">{p.staff ? p.staff.designation || 'Staff' : p.student ? `${p.student.batch?.name || ''} · ${p.student.admissionNo}` : <Link to="/biometric/punches?type=unknown">Link this ID</Link>}</div>
                        </td>
                        <td><SourceBadge source={p.source} device={p.device?.name} /></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              ) : <Empty text="No punches yet." icon={Fingerprint} />}
            </div>
            <div className="stack">
              <div className="card">
                <div className="card-head"><h2>Machines & kiosks</h2><Link className="btn btn-sm" to="/biometric/devices">Manage</Link></div>
                {d.devices.length ? (
                  <div className="card-pad stack" style={{ gap: 8 }}>
                    {d.devices.map((v) => (
                      <div key={v._id} className="row between">
                        <span className="row" style={{ gap: 8 }}>{v.kind === 'kiosk' ? <ScanFace size={16} /> : <Cpu size={16} />}<span><strong>{v.name}</strong>{v.location ? <span className="muted small"> · {v.location}</span> : null}</span></span>
                        {v.status === 'pending' ? <Badge tone="warn">Waiting for approval</Badge> : v.status === 'disabled' ? <Badge>Off</Badge> : v.online ? <Badge tone="good">Online</Badge> : <Badge tone="bad" title={v.lastSeenAt ? `Last seen ${new Date(v.lastSeenAt).toLocaleString('en-IN')}` : 'Never connected'}>Offline</Badge>}
                      </div>
                    ))}
                  </div>
                ) : <Empty text="None added yet." icon={Cpu} />}
              </div>
              <div className="card">
                <div className="card-head"><h2>Staff today</h2><Link className="btn btn-sm" to="/staff-attendance">Register</Link></div>
                {d.staffList.length ? (
                  <div className="table-wrap" style={{ maxHeight: 420 }}>
                    <table className="table">
                      <tbody>{d.staffList.map((s) => (
                        <tr key={s._id}>
                          <td><div className="cell-title">{s.name}</div><div className="cell-sub">{s.designation}</div></td>
                          <td className="mono small">{s.in ? `${s.in}${s.out ? ` – ${s.out}` : ''}` : ''}{s.late > 0 && <div className="cell-sub" style={{ color: 'var(--bad-text)' }}>late {s.late} min</div>}</td>
                          <td className="right"><StaffCode code={s.code} /></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <Empty text="No staff use biometric attendance yet. Give them machine IDs under Enrolment, enrol faces, or ask them to register their phones." icon={Smartphone} />}
              </div>
            </div>
          </div>
        </>
      )}</Async>
    </>
  )
}
