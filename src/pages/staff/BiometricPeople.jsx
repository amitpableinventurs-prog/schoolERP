import { useState } from 'react'
import { Hash, ScanFace, Smartphone, Trash2 } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { timeAgo } from '../../lib/format.js'
import { Async, Badge, BatchSelect, Confirm, Empty, PageHead, SearchInput, Tabs, useAction, useApi, useToast } from '../../components/ui.jsx'
import FaceEnroll from '../../components/FaceEnroll.jsx'

// Machine ID box: saves when you leave the box or press Enter.
function BioIdInput({ type, person, onSaved }) {
  const [value, setValue] = useState(person.bioId || '')
  const [run, busy] = useAction()
  const save = async () => {
    const next = value.trim()
    if ((person.bioId || '') === next) return
    const r = await run(() => api.put(`/biometric/people/${type}/${person._id}`, { bioId: next }))
    if (!r) return setValue(person.bioId || '')
    onSaved(next ? `Machine ID ${next} given to ${person.name}${r.claimed ? ` (${r.claimed} earlier punch${r.claimed > 1 ? 'es' : ''} now count)` : ''}.` : `Machine ID removed from ${person.name}.`)
  }
  return (
    <input
      className="input mono" style={{ width: 110 }} inputMode="numeric" placeholder="—" aria-label={`Machine ID of ${person.name}`}
      value={value} disabled={busy}
      onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 9))}
      onBlur={save}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  )
}

function FaceCell({ type, person, onEnrol, onRemove }) {
  if (!person.face) return <button className="btn btn-sm" onClick={onEnrol}><ScanFace size={13} /> Enrol face</button>
  return (
    <span className="row" style={{ gap: 6 }}>
      <Badge tone="good" title={`Saved ${timeAgo(person.face.at)}`}><ScanFace size={11} /> {person.face.samples} sample{person.face.samples > 1 ? 's' : ''}</Badge>
      <button className="btn btn-ghost btn-sm" onClick={onEnrol}>Redo</button>
      <button className="btn btn-ghost btn-icon btn-sm" onClick={onRemove} aria-label={`Remove ${type === 'staff' ? 'staff' : 'student'} face`}><Trash2 size={13} /></button>
    </span>
  )
}

function StaffTab({ shifts }) {
  const [q, setQ] = useState('')
  const state = useApi(`/biometric/people${qs({ type: 'staff', q })}`)
  const [enrol, setEnrol] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [run, busy] = useAction()
  const toast = useToast()
  const saved = (message) => { if (message) toast(message); state.reload() }
  const update = async (p, body, message) => { if (await run(() => api.put(`/biometric/people/staff/${p._id}`, body), message)) state.reload() }
  return (
    <>
      <div className="row between mb" style={{ gap: 10, flexWrap: 'wrap' }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search staff…" />
        <button className="btn" disabled={busy} onClick={() => setConfirm({ kind: 'assign' })}><Hash size={14} /> Give IDs to staff without one</button>
      </div>
      <Async state={state}>{(d) => (d.people.length ? (
        <div className="card">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Staff</th><th>Machine ID</th><th>Shift</th><th>Face (kiosk)</th><th>Phone fingerprint</th><th title="Phone punches accepted outside the campus geofence">Punch anywhere</th></tr></thead>
              <tbody>{d.people.map((p) => (
                <tr key={p._id}>
                  <td><div className="cell-title">{p.name}</div><div className="cell-sub">{p.designation}{p.department ? ` · ${p.department}` : ''}</div></td>
                  <td><BioIdInput key={p.bioId || 'none'} type="staff" person={p} onSaved={saved} /></td>
                  <td>
                    <select className="select" value={p.shift && shifts.some((s) => s.id === p.shift) ? p.shift : shifts[0]?.id} onChange={(e) => update(p, { shift: e.target.value }, 'Shift changed.')} disabled={busy}>
                      {shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start}–{s.end})</option>)}
                    </select>
                  </td>
                  <td><FaceCell type="staff" person={p} onEnrol={() => setEnrol(p)} onRemove={() => setConfirm({ kind: 'face', person: p })} /></td>
                  <td>
                    {p.phones.length ? (
                      <span className="row" style={{ gap: 6 }}>
                        <Badge tone="good" title={p.phones.map((x) => `${x.name}${x.lastUsedAt ? `, last used ${timeAgo(x.lastUsedAt)}` : ''}`).join('\n')}><Smartphone size={11} /> {p.phones[0].name}</Badge>
                        <button className="btn btn-ghost btn-sm" onClick={() => setConfirm({ kind: 'phone', person: p })}>Reset</button>
                      </span>
                    ) : <span className="small muted">Not registered</span>}
                  </td>
                  <td><input type="checkbox" checked={Boolean(p.punchAnywhere)} disabled={busy} onChange={(e) => update(p, { punchAnywhere: e.target.checked }, e.target.checked ? `${p.name} can punch from anywhere.` : `${p.name} must be on campus to punch.`)} aria-label={`${p.name} may punch from anywhere`} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      ) : <Empty text="No active staff found." />)}</Async>
      <p className="small muted mt">Staff register their own phone from <strong>My Attendance</strong> on that phone (one phone each). &quot;Reset&quot; lets them register a new phone.</p>
      {enrol && <FaceEnroll type="staff" person={enrol} onClose={() => setEnrol(null)} onSaved={() => { setEnrol(null); state.reload() }} />}
      {confirm && <Confirm
        danger={confirm.kind !== 'assign'}
        confirmLabel={confirm.kind === 'assign' ? 'Give IDs' : confirm.kind === 'phone' ? 'Reset phone' : 'Remove face'}
        text={confirm.kind === 'assign' ? 'Every active staff member without a machine ID gets the next free number from 1001. The names are sent to all approved machines.' : confirm.kind === 'phone' ? `Remove ${confirm.person.name}'s registered phone? They can then register a new one.` : `Remove ${confirm.person.name}'s face from the kiosk?`}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          const c = confirm
          let r
          if (c.kind === 'assign') r = await run(() => api.post('/biometric/people/assign-ids', { type: 'staff' }))
          if (c.kind === 'phone') r = await run(() => api.del(`/biometric/people/staff/${c.person._id}/phones`), 'Phone reset.')
          if (c.kind === 'face') r = await run(() => api.del(`/biometric/people/staff/${c.person._id}/face`), 'Face removed.')
          if (r && c.kind === 'assign') toast(r.assigned ? `${r.assigned} machine ID(s) given: ${r.first}–${r.last}.` : 'Everyone already has a machine ID.')
          setConfirm(null)
          if (r) state.reload()
        }}
      />}
    </>
  )
}

function StudentTab() {
  const [batch, setBatch] = useState('')
  const [q, setQ] = useState('')
  const state = useApi(`/biometric/people${qs({ type: 'student', batch, q })}`)
  const [enrol, setEnrol] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [run, busy] = useAction()
  const toast = useToast()
  const saved = (message) => { if (message) toast(message); state.reload() }
  return (
    <>
      <div className="row between mb" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <BatchSelect value={batch} onChange={setBatch} allLabel="Choose class / batch" />
          <SearchInput value={q} onChange={setQ} placeholder="Name, admission no or ID…" />
        </div>
        <button className="btn" disabled={busy || !batch} onClick={() => setConfirm({ kind: 'assign' })} title={batch ? '' : 'Choose a class first'}><Hash size={14} /> Give IDs to this class</button>
      </div>
      <Async state={state}>{(d) => (d.needFilter ? <Empty text="Choose a class or search for a student." /> : d.people.length ? (
        <div className="card">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Roll</th><th>Student</th><th>Machine ID</th><th>Face (kiosk)</th></tr></thead>
              <tbody>{d.people.map((p) => (
                <tr key={p._id}>
                  <td className="mono">{p.rollNo ?? '—'}</td>
                  <td><div className="cell-title">{p.name}</div><div className="cell-sub">{p.admissionNo} · {p.batch?.name}</div></td>
                  <td><BioIdInput key={p.bioId || 'none'} type="student" person={p} onSaved={saved} /></td>
                  <td><FaceCell type="student" person={p} onEnrol={() => setEnrol(p)} onRemove={() => setConfirm({ kind: 'face', person: p })} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      ) : <Empty text="No active students found." />)}</Async>
      <p className="small muted mt">A student&apos;s first punch of the day marks them present in the class register (teachers can still change it).</p>
      {enrol && <FaceEnroll type="student" person={enrol} onClose={() => setEnrol(null)} onSaved={() => { setEnrol(null); state.reload() }} />}
      {confirm && <Confirm
        danger={confirm.kind !== 'assign'}
        confirmLabel={confirm.kind === 'assign' ? 'Give IDs' : 'Remove face'}
        text={confirm.kind === 'assign' ? 'Every active student of this class without a machine ID gets the next free number from 100001, in roll-number order. The names are sent to all approved machines.' : `Remove ${confirm.person.name}'s face from the kiosk?`}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          const c = confirm
          const r = c.kind === 'assign'
            ? await run(() => api.post('/biometric/people/assign-ids', { type: 'student', batch }))
            : await run(() => api.del(`/biometric/people/student/${c.person._id}/face`), 'Face removed.')
          if (r && c.kind === 'assign') toast(r.assigned ? `${r.assigned} machine ID(s) given: ${r.first}–${r.last}.` : 'Everyone in this class already has a machine ID.')
          setConfirm(null)
          if (r) state.reload()
        }}
      />}
    </>
  )
}

export default function BiometricPeople() {
  const [tab, setTab] = useState('staff')
  const settings = useApi('/biometric/settings')
  return (
    <>
      <PageHead title="Enrolment" subtitle="Machine IDs for fingerprint / face machines, faces for the kiosk, and staff phones." />
      <div className="alert alert-info mb small">
        <strong>Machine ID</strong> = the user number on the eSSL / ZKTeco machine. Give IDs here, send the names to the machine (Machines &amp; Kiosks → Manage), then enrol each finger on the machine under the same number.
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'staff', label: 'Staff' }, { value: 'student', label: 'Students' }]} />
      <div className="mt">
        {tab === 'staff' ? <Async state={settings}>{(s) => <StaffTab shifts={s.settings.shifts} />}</Async> : <StudentTab />}
      </div>
    </>
  )
}
