import { useState } from 'react'
import { Ban, CalendarClock, ExternalLink, MapPin, Pencil, Plus, RotateCcw, Trash2, Users, Video } from 'lucide-react'
import { api } from '../../lib/api.js'
import { isAdmin, myWings, useAuth, WING_LABEL } from '../../lib/auth.jsx'
import { fmtDate, fmtDateTime, today } from '../../lib/format.js'
import { Async, Badge, Confirm, Empty, Field, Modal, PageHead, Segmented, useAction, useApi, useBatches } from '../../components/ui.jsx'

const AUDIENCE = { students: 'Students & parents', all: 'Everyone', parents: 'Parents only', staff: 'Staff only' }
const MODE = { zoom: 'Zoom (created automatically)', link: 'Other link (Meet, Teams, YouTube Live…)', offline: 'In person (hall / room)' }

const when = (s) => `${fmtDate(s.date)} · ${s.start} · ${s.durationMin} min`

/* ── Zoom connection ── */

function ZoomConnection({ onClose }) {
  const state = useApi('/seminars/zoom')
  const [form, setForm] = useState(null)
  const [result, setResult] = useState(null)
  const [run, busy] = useAction()
  const d = state.data
  const f = form || (d && { accountId: d.accountId, clientId: d.clientId, clientSecret: '', hostEmail: d.hostEmail })
  const set = (k) => (e) => setForm({ ...f, [k]: e.target.value })
  const save = async (e) => {
    e.preventDefault()
    if (!(await run(() => api.put('/seminars/zoom', f), 'Zoom details saved.'))) return
    setForm(null)
    state.reload()
    setResult(await run(() => api.post('/seminars/zoom/test')))
  }
  const test = async () => setResult(await run(() => api.post('/seminars/zoom/test')))
  const disconnect = async () => {
    if (await run(() => api.put('/seminars/zoom', { disconnect: true }), 'Disconnected.')) { setForm(null); setResult(null); state.reload() }
  }
  return (
    <Modal title="Zoom connection" size="lg" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn btn-primary" form="zoom-form" disabled={busy}>Save &amp; test</button></>}>
      <Async state={state}>{() => (
        <>
          <div className={`alert ${d.connected ? 'alert-success' : 'alert-info'} mb`}>
            {d.connected
              ? d.source === 'server' ? 'Connected through the server’s Zoom app (set in .env). Save your own app below to use your institute’s Zoom account instead.' : 'Connected to your Zoom app. New online seminars get a Zoom meeting automatically.'
              : 'Not connected. Until it is, choose “Other link” for online seminars and paste a meeting link.'}
          </div>
          <ol className="small text-2 mb" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Sign in at <a href="https://marketplace.zoom.us/" target="_blank" rel="noreferrer">marketplace.zoom.us</a> with the Zoom account that will host the seminars (a free account works; free meetings with 3+ people stop after 40 minutes).</li>
            <li><strong>Develop → Build App → Server-to-Server OAuth</strong>, give it a name.</li>
            <li>Scopes: <code>meeting:write:meeting:admin</code>, <code>meeting:update:meeting:admin</code>, <code>meeting:delete:meeting:admin</code>, <code>meeting:read:meeting:admin</code>, <code>user:read:user:admin</code>. Then <strong>Activate</strong> the app.</li>
            <li>Copy the Account ID, Client ID and Client secret here.</li>
          </ol>
          <form id="zoom-form" className="form-grid" onSubmit={save}>
            <Field label="Account ID *"><input className="input mono" value={f.accountId} onChange={set('accountId')} required /></Field>
            <Field label="Client ID *"><input className="input mono" value={f.clientId} onChange={set('clientId')} required /></Field>
            <Field label="Client secret *" hint={d.hasSecret ? 'Saved. Leave empty to keep it.' : ''}><input className="input mono" type="password" autoComplete="new-password" value={f.clientSecret} onChange={set('clientSecret')} required={!d.hasSecret} placeholder={d.hasSecret ? '••••••••' : ''} /></Field>
            <Field label="Host email (optional)" hint="A user on that Zoom account who hosts the meetings. Empty = the app owner."><input className="input" type="email" value={f.hostEmail} onChange={set('hostEmail')} /></Field>
          </form>
          <div className="row mt">
            {d.connected && <button type="button" className="btn btn-sm" onClick={test} disabled={busy}>Test connection</button>}
            {d.hasSecret && <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={disconnect} disabled={busy}>Disconnect</button>}
          </div>
          {result?.ok && <div className="alert alert-success mt">Zoom works. Host: <strong>{result.host.name || result.host.email}</strong> ({result.host.email}) · {result.host.type}</div>}
        </>
      )}</Async>
    </Modal>
  )
}

/* ── Seminar form ── */

function BatchChecks({ value, onChange, wings }) {
  const batches = useBatches().filter((b) => wings.includes(b.type))
  const toggle = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  return (
    <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
      {batches.map((b) => <label key={b._id} className="check"><input type="checkbox" checked={value.includes(b._id)} onChange={() => toggle(b._id)} /> {b.name}</label>)}
    </div>
  )
}

function SeminarForm({ seminar, zoomConnected, onClose, onSaved }) {
  const { user } = useAuth()
  const wings = myWings(user)
  const [form, setForm] = useState(() => seminar ? {
    ...seminar, batches: (seminar.batches || []).map((b) => b._id || b), wing: seminar.wing || '', joinUrl: seminar.mode === 'link' ? seminar.joinUrl || '' : '', passcode: seminar.passcode || '', venue: seminar.venue || '', recordingUrl: seminar.recordingUrl || '', description: seminar.description || '', speaker: seminar.speaker || '',
  } : {
    title: '', speaker: '', description: '', date: today(), start: '11:00', durationMin: 60, audience: 'students', wing: '', batches: [],
    mode: zoomConnected ? 'zoom' : 'link', joinUrl: '', passcode: '', venue: '', record: false, recordingUrl: '', announce: true,
  })
  const [run, busy] = useAction()
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
  const submit = async (e) => {
    e.preventDefault()
    const body = { ...form, wing: form.wing || null, joinUrl: form.mode === 'link' ? form.joinUrl : undefined }
    const saved = await run(() => (seminar ? api.put(`/seminars/${seminar._id}`, body) : api.post('/seminars', body)), seminar ? 'Seminar updated.' : form.mode === 'zoom' ? 'Seminar scheduled - Zoom meeting created.' : 'Seminar scheduled.')
    if (saved) onSaved()
  }
  return (
    <Modal title={seminar ? 'Edit seminar' : 'New seminar / live class'} size="lg" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="seminar-form" disabled={busy}>{busy ? 'Saving…' : seminar ? 'Save' : 'Schedule'}</button></>}>
      <form id="seminar-form" className="form-grid" onSubmit={submit}>
        <Field label="Title *" full><input className="input" value={form.title} onChange={set('title')} required placeholder="Career guidance after Class 12" /></Field>
        <Field label="Speaker"><input className="input" value={form.speaker} onChange={set('speaker')} placeholder="Dr. Neha Sharma, IIT Delhi" /></Field>
        <Field label="Who is it for"><select className="select" value={form.audience} onChange={set('audience')}>{Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Date *"><input className="input" type="date" value={form.date} onChange={set('date')} required /></Field>
        <div className="row" style={{ gap: 10 }}>
          <Field label="Starts at *"><input className="input" type="time" value={form.start} onChange={set('start')} required /></Field>
          <Field label="Minutes"><input className="input" type="number" min="10" max="600" value={form.durationMin} onChange={set('durationMin')} /></Field>
        </div>
        <Field label="How" full>
          <select className="select" value={form.mode} onChange={set('mode')}>
            {Object.entries(MODE).map(([k, v]) => <option key={k} value={k} disabled={k === 'zoom' && !zoomConnected && seminar?.mode !== 'zoom'}>{v}{k === 'zoom' && !zoomConnected ? ' - connect Zoom first' : ''}</option>)}
          </select>
        </Field>
        {form.mode === 'link' && <>
          <Field label="Meeting link *"><input className="input" type="url" value={form.joinUrl} onChange={set('joinUrl')} required placeholder="https://meet.google.com/…" /></Field>
          <Field label="Passcode"><input className="input" value={form.passcode} onChange={set('passcode')} /></Field>
        </>}
        {form.mode === 'offline' && <Field label="Venue" full><input className="input" value={form.venue} onChange={set('venue')} placeholder="Main auditorium" /></Field>}
        {form.mode === 'zoom' && <label className="check full"><input type="checkbox" checked={form.record} onChange={set('record')} /> Record to the Zoom cloud (paid Zoom plans)</label>}
        <Field label="Classes" full hint="None ticked = the whole wing (or the whole institute)."><BatchChecks value={form.batches} onChange={(v) => setForm({ ...form, batches: v })} wings={wings} /></Field>
        {!form.batches.length && (
          <Field label="Wing">
            <select className="select" value={form.wing} onChange={set('wing')}>
              {user.role === 'superadmin' || !user.wings ? <option value="">Whole institute</option> : null}
              {wings.map((w) => <option key={w} value={w}>{WING_LABEL[w]}</option>)}
            </select>
          </Field>
        )}
        <Field label="About the seminar" full><textarea className="textarea" value={form.description} onChange={set('description')} style={{ minHeight: 90 }} /></Field>
        {seminar && <Field label="Recording link (after the seminar)" full><input className="input" type="url" value={form.recordingUrl} onChange={set('recordingUrl')} placeholder="https://…" /></Field>}
        {!seminar && <label className="check full"><input type="checkbox" checked={form.announce} onChange={set('announce')} /> Post a notice about it</label>}
      </form>
    </Modal>
  )
}

/* ── Registrations ── */

function Registrations({ id, onClose }) {
  const state = useApi(`/seminars/${id}`)
  return (
    <Modal title="Registered students" onClose={onClose}>
      <Async state={state}>{(s) => s.registrations.length ? (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>#</th><th>Student</th><th>Registered</th></tr></thead>
          <tbody>{s.registrations.map((r, i) => <tr key={i}><td>{i + 1}</td><td>{r.student?.name || r.name}<div className="cell-sub">{r.student?.admissionNo}</div></td><td className="small">{fmtDateTime(r.at)}</td></tr>)}</tbody>
        </table></div>
      ) : <Empty text="Nobody has registered yet." icon={Users} />}</Async>
    </Modal>
  )
}

/* ── Page ── */

export default function Seminars() {
  const { user } = useAuth()
  const [whenTab, setWhenTab] = useState('upcoming')
  const state = useApi(`/seminars?when=${whenTab}`)
  const zoom = useApi('/seminars/zoom')
  const [form, setForm] = useState(null) // {} new | seminar
  const [showZoom, setShowZoom] = useState(false)
  const [regs, setRegs] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [run, busy] = useAction()
  const zoomConnected = Boolean(zoom.data?.connected)
  const reload = () => { state.reload(); zoom.reload() }

  const start = async (s) => {
    const r = await run(() => api.post(`/seminars/${s._id}/start`))
    if (r?.url) window.open(r.url, '_blank', 'noopener')
  }

  return (
    <>
      <PageHead title="Seminars & Live Classes" subtitle="Schedule seminars, webinars and live classes - on Zoom, any meeting link, or in a hall.">
        {isAdmin(user) && <button className="btn" onClick={() => setShowZoom(true)}><Video size={15} /> Zoom {zoom.data ? (zoomConnected ? <Badge tone="good">Connected</Badge> : <Badge tone="warn">Not connected</Badge>) : null}</button>}
        <button className="btn btn-primary" onClick={() => setForm({})}><Plus size={16} /> New seminar</button>
      </PageHead>
      {zoom.data && !zoomConnected && (
        <div className="alert alert-info mb">Zoom is not connected, so online seminars need a meeting link pasted in. {isAdmin(user) ? <button className="btn btn-sm" onClick={() => setShowZoom(true)} style={{ marginLeft: 8 }}>Connect Zoom</button> : 'Ask an admin to connect Zoom.'}</div>
      )}
      <div className="filters"><Segmented value={whenTab} onChange={setWhenTab} options={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past' }, { value: 'all', label: 'All' }]} /></div>
      <Async state={state}>{(rows) => rows.length ? (
        <div className="stack">
          {rows.map((s) => (
            <div className="card card-pad" key={s._id} style={s.status === 'cancelled' ? { opacity: 0.65 } : undefined}>
              <div className="row between" style={{ alignItems: 'flex-start', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <h2 className="row" style={{ gap: 8 }}>{s.title} {s.status === 'cancelled' && <Badge tone="bad">Cancelled</Badge>} {s.over && s.status !== 'cancelled' && <Badge>Over</Badge>}</h2>
                  <div className="small muted row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <CalendarClock size={13} /> {when(s)}{s.speaker ? ` · ${s.speaker}` : ''}
                  </div>
                  <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                    <Badge tone="info">{AUDIENCE[s.audience]}</Badge>
                    {s.batches?.length ? s.batches.map((b) => <Badge key={b._id}>{b.name}</Badge>) : <Badge>{s.wing ? `${WING_LABEL[s.wing]} wing` : 'Whole institute'}</Badge>}
                    {s.mode === 'zoom' && <Badge tone="info"><Video size={11} /> Zoom{s.meetingId ? ` ${s.meetingId.replace(/(\d{3})(\d{4})(\d+)/, '$1 $2 $3')}` : ''}</Badge>}
                    {s.mode === 'link' && <Badge><ExternalLink size={11} /> Online link</Badge>}
                    {s.mode === 'offline' && <Badge><MapPin size={11} /> {s.venue || 'In person'}</Badge>}
                    <button className="btn btn-sm btn-ghost" onClick={() => setRegs(s._id)}><Users size={13} /> {s.registered} registered</button>
                  </div>
                  {s.description && <p className="pre small text-2" style={{ marginTop: 8 }}>{s.description}</p>}
                  {s.recordingUrl && <a className="small" href={s.recordingUrl} target="_blank" rel="noreferrer">Recording →</a>}
                </div>
                <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                  {s.status === 'scheduled' && !s.over && s.mode === 'zoom' && <button className="btn btn-sm btn-primary" onClick={() => start(s)} disabled={busy}><Video size={13} /> Start as host</button>}
                  {s.status === 'scheduled' && !s.over && s.mode === 'link' && s.joinUrl && <a className="btn btn-sm btn-primary" href={s.joinUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open</a>}
                  <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setForm(s)} aria-label="Edit"><Pencil size={14} /></button>
                  {s.status === 'scheduled'
                    ? <button className="btn btn-ghost btn-icon btn-sm" title="Cancel seminar" onClick={async () => { if (await run(() => api.post(`/seminars/${s._id}/cancel`), 'Seminar cancelled.')) state.reload() }} aria-label="Cancel"><Ban size={14} /></button>
                    : <button className="btn btn-ghost btn-icon btn-sm" title="Schedule again" onClick={async () => { if (await run(() => api.post(`/seminars/${s._id}/cancel`, { restore: true }), 'Seminar restored.')) state.reload() }} aria-label="Restore"><RotateCcw size={14} /></button>}
                  <button className="btn btn-ghost btn-icon btn-sm btn-danger" onClick={() => setDeleting(s)} aria-label="Delete"><Trash2 size={14} /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : <Empty text={whenTab === 'past' ? 'No past seminars.' : 'No seminars scheduled.'} icon={Video}><button className="btn btn-primary" onClick={() => setForm({})}><Plus size={15} /> Schedule one</button></Empty>}</Async>
      {form && <SeminarForm seminar={form._id ? form : null} zoomConnected={zoomConnected} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload() }} />}
      {showZoom && <ZoomConnection onClose={() => { setShowZoom(false); zoom.reload() }} />}
      {regs && <Registrations id={regs} onClose={() => setRegs(null)} />}
      {deleting && <Confirm text={`Delete "${deleting.title}"?${deleting.mode === 'zoom' ? ' Its Zoom meeting is deleted too.' : ''}`} busy={busy} onClose={() => setDeleting(null)} onConfirm={async () => { if (await run(() => api.del(`/seminars/${deleting._id}`), 'Deleted.')) { setDeleting(null); state.reload() } }} />}
    </>
  )
}
