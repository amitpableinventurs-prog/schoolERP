import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Download, Link2, MapPin, Plus, Trash2 } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { fmtDate, fmtDateTime, today } from '../../lib/format.js'
import { Async, Confirm, Empty, Field, Modal, PageHead, SearchInput, useAction, useApi } from '../../components/ui.jsx'
import { PersonPicker, SourceBadge } from '../../components/BiometricBits.jsx'

function AddPunch({ onClose, onSaved }) {
  const [person, setPerson] = useState(null)
  const [form, setForm] = useState({ date: today(), time: '', note: '' })
  const [run, busy] = useAction()
  const submit = async (e) => {
    e.preventDefault()
    if (!person) return
    if (await run(() => api.post('/biometric/punches', { type: person.type, id: person.id, ...form }), `Punch added for ${person.name}.`)) onSaved()
  }
  return (
    <Modal title="Add a punch by hand" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="punch-form" disabled={busy || !person}>Add punch</button></>}>
      <form id="punch-form" className="stack" onSubmit={submit}>
        <PersonPicker value={person} onChange={setPerson} />
        <div className="form-grid">
          <Field label="Date"><input className="input" type="date" max={today()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required /></Field>
          <Field label="Time"><input className="input" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} required /></Field>
          <Field label="Reason" full><input className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Forgot to punch, machine was down…" /></Field>
        </div>
        <p className="small muted" style={{ margin: 0 }}>For a forgotten in or out punch. The day&apos;s in / out time, late and half day are worked out again.</p>
      </form>
    </Modal>
  )
}

function LinkId({ item, onClose, onSaved }) {
  const [person, setPerson] = useState(null)
  const [replace, setReplace] = useState(false)
  const [run, busy] = useAction()
  const save = async () => {
    const r = await run(() => api.post('/biometric/unknown-ids/link', { bioId: item.bioId, type: person.type, id: person.id, replace }))
    if (r) onSaved(`Machine ID ${item.bioId} linked to ${r.name}; ${r.claimed} punch${r.claimed === 1 ? '' : 'es'} now count.`)
  }
  return (
    <Modal title={`Link machine ID ${item.bioId}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !person} onClick={save}>Link</button></>}>
      <div className="stack">
        <p className="small text-2" style={{ margin: 0 }}>{item.count} punch{item.count === 1 ? '' : 'es'} since {fmtDate(item.first)}{item.machineName ? <> · name on the machine: <strong>{item.machineName}</strong></> : null}. Who is it?</p>
        <PersonPicker value={person} onChange={setPerson} />
        {person?.bioId && person.bioId !== item.bioId && (
          <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> {person.name} already has ID {person.bioId} - replace it with {item.bioId}</label>
        )}
      </div>
    </Modal>
  )
}

function UnknownIds({ onLinked }) {
  const state = useApi('/biometric/unknown-ids')
  const [linking, setLinking] = useState(null)
  if (!state.data?.length) return null
  return (
    <div className="card mb">
      <div className="card-head"><h2>Machine IDs not linked to anyone</h2><span className="small muted">Their punches count once linked</span></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Machine ID</th><th>Name on machine</th><th className="num">Punches</th><th>Last punch</th><th>Machine</th><th /></tr></thead>
          <tbody>{state.data.map((u) => (
            <tr key={u.bioId}>
              <td className="mono">{u.bioId}</td>
              <td>{u.machineName || <span className="muted">—</span>}</td>
              <td className="num">{u.count}</td>
              <td className="small">{fmtDateTime(u.last)}</td>
              <td className="small">{u.devices.join(', ')}</td>
              <td className="right"><button className="btn btn-sm" onClick={() => setLinking(u)}><Link2 size={13} /> Link</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {linking && <LinkId item={linking} onClose={() => setLinking(null)} onSaved={(message) => { setLinking(null); state.reload(); onLinked(message) }} />}
    </div>
  )
}

function detail(p) {
  const bits = []
  if (p.source === 'phone' && p.distance != null) bits.push(<span key="d" className="row" style={{ gap: 3 }}><MapPin size={11} /> {p.distance} m from campus{p.accuracy ? ` (±${p.accuracy} m)` : ''}</span>)
  if (p.source === 'face' && p.score != null) bits.push(<span key="s">match {Math.round((1 - p.score) * 100)}%</span>)
  if (p.note) bits.push(<span key="n">{p.note}</span>)
  if (p.by) bits.push(<span key="b">by {p.by}</span>)
  return bits.length ? <div className="small muted stack" style={{ gap: 2 }}>{bits}</div> : null
}

function toCsv(rows) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = [['Date', 'Time', 'Name', 'Type', 'Class / designation', 'Machine ID', 'Source', 'Device', 'Verified by', 'Note'].map(esc).join(',')]
  for (const p of rows) {
    lines.push([p.date, p.time, p.staff?.name || p.student?.name || '', p.staff ? 'Staff' : p.student ? 'Student' : 'Unknown', p.staff?.designation || p.student?.batch?.name || '', p.bioId || p.staff?.bioId || p.student?.bioId || '', p.source, p.device?.name || '', p.verify || '', p.note || ''].map(esc).join(','))
  }
  // The byte-order mark makes Excel read the names as UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `punches-${rows[0]?.date || 'log'}.csv` })
  a.click()
  URL.revokeObjectURL(url)
}

export default function BiometricPunches() {
  const [params, setParams] = useSearchParams()
  const [filters, setFilters] = useState({ from: today(), to: today(), source: '', type: params.get('type') || '', q: '' })
  const state = useApi(`/biometric/punches${qs(filters)}`)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(null)
  const [message, setMessage] = useState(null)
  const [run, busy] = useAction()
  const set = (patch) => {
    setFilters({ ...filters, ...patch })
    if (patch.type !== undefined) setParams(patch.type ? { type: patch.type } : {}, { replace: true })
  }

  return (
    <>
      <PageHead title="Punch Log" subtitle="Every punch from machines, the face kiosk, staff phones and entries made by hand.">
        <button className="btn" disabled={!state.data?.punches?.length} onClick={() => toCsv(state.data.punches)}><Download size={14} /> Export</button>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={14} /> Add punch</button>
      </PageHead>
      {message && <div className="alert alert-info mb">{message}</div>}
      <UnknownIds onLinked={(m) => { setMessage(m); state.reload() }} />
      <div className="filters" style={{ flexWrap: 'wrap' }}>
        <Field label="From"><input className="input" type="date" value={filters.from} onChange={(e) => set({ from: e.target.value, to: e.target.value > filters.to ? e.target.value : filters.to })} /></Field>
        <Field label="To"><input className="input" type="date" value={filters.to} min={filters.from} onChange={(e) => set({ to: e.target.value })} /></Field>
        <Field label="Who">
          <select className="select" value={filters.type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">Everyone</option><option value="staff">Staff</option><option value="student">Students</option><option value="unknown">IDs not linked</option>
          </select>
        </Field>
        <Field label="Source">
          <select className="select" value={filters.source} onChange={(e) => set({ source: e.target.value })}>
            <option value="">All</option><option value="device">Machine</option><option value="face">Face kiosk</option><option value="phone">Phone</option><option value="manual">By hand</option>
          </select>
        </Field>
        <Field label="Search"><SearchInput value={filters.q} onChange={(q) => set({ q })} placeholder="Name, admission no, ID…" /></Field>
      </div>
      <Async state={state}>{(d) => (d.punches.length ? (
        <div className="card">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>When</th><th>Who</th><th>Machine ID</th><th>Source</th><th>Details</th><th /></tr></thead>
              <tbody>{d.punches.map((p) => (
                <tr key={p._id}>
                  <td className="nowrap"><div className="mono">{p.time.slice(0, 5)}</div><div className="cell-sub">{fmtDate(p.date)}</div></td>
                  <td>
                    <div className="cell-title">{p.staff?.name || p.student?.name || <span className="muted">Not linked</span>}</div>
                    <div className="cell-sub">{p.staff ? p.staff.designation || 'Staff' : p.student ? `${p.student.batch?.name || ''} · ${p.student.admissionNo}` : ''}</div>
                  </td>
                  <td className="mono small">{p.bioId || p.staff?.bioId || p.student?.bioId || '—'}</td>
                  <td><SourceBadge source={p.source} device={p.device?.name} verify={p.verify} /></td>
                  <td>{detail(p)}</td>
                  <td className="right"><button className="btn btn-ghost btn-icon btn-sm" onClick={() => setDeleting(p)} aria-label="Delete punch"><Trash2 size={14} /></button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {d.capped && <div className="card-pad small muted">Showing the latest 1,000 punches. Narrow the dates to see older ones.</div>}
        </div>
      ) : <Empty text="No punches for these filters." />)}</Async>
      {adding && <AddPunch onClose={() => setAdding(false)} onSaved={() => { setAdding(false); state.reload() }} />}
      {deleting && <Confirm text={`Delete the ${deleting.time.slice(0, 5)} punch of ${deleting.staff?.name || deleting.student?.name || `ID ${deleting.bioId}`} on ${fmtDate(deleting.date)}? A staff member's day is worked out again; a student's class attendance is not changed.`} busy={busy} onClose={() => setDeleting(null)} onConfirm={async () => {
        if (await run(() => api.del(`/biometric/punches/${deleting._id}`), 'Punch deleted.')) state.reload()
        setDeleting(null)
      }} />}
    </>
  )
}
