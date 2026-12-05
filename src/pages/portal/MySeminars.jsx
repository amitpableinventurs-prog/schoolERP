import { CalendarClock, ExternalLink, MapPin, PlayCircle, Video } from 'lucide-react'
import { api as http } from '../../lib/api.js'
import { fmtDate } from '../../lib/format.js'
import { Async, Badge, Empty, PageHead, useAction, useApi } from '../../components/ui.jsx'
import { useScope } from '../../lib/scope.jsx'

function SeminarCard({ s, onToggle, busy, viewer }) {
  const mode = s.mode === 'offline' ? <><MapPin size={12} /> {s.venue || 'In person'}</> : <><Video size={12} /> Online{s.mode === 'zoom' ? ' (Zoom)' : ''}</>
  return (
    <div className="card card-pad" style={s.status === 'cancelled' || s.over ? { opacity: 0.75 } : undefined}>
      <div className="row between" style={{ alignItems: 'flex-start', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <h2 className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {s.title}
            {s.live && <Badge tone="good">Live now</Badge>}
            {s.status === 'cancelled' && <Badge tone="bad">Cancelled</Badge>}
          </h2>
          <div className="small muted row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            <CalendarClock size={13} /> {fmtDate(s.date)} · {s.start} · {s.durationMin} min{s.speaker ? ` · ${s.speaker}` : ''}
          </div>
          <div className="small row" style={{ gap: 6, marginTop: 6 }}>{mode}{s.registeredCount > 0 && <span className="muted">· {s.registeredCount} registered</span>}</div>
          {s.description && <p className="pre small text-2" style={{ marginTop: 8 }}>{s.description}</p>}
          {s.live && s.passcode && <div className="small" style={{ marginTop: 6 }}>Passcode: <strong className="mono">{s.passcode}</strong></div>}
        </div>
        <div className="stack" style={{ gap: 6, flexShrink: 0, alignItems: 'flex-end' }}>
          {s.live && s.joinUrl && <a className="btn btn-primary" href={s.joinUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Join</a>}
          {!s.over && s.status === 'scheduled' && (
            <button className={`btn btn-sm ${s.registered ? '' : 'btn-primary'}`} onClick={() => onToggle(s)} disabled={busy}>{s.registered ? '✓ Registered' : 'Register'}</button>
          )}
          {s.recordingUrl && <a className="btn btn-sm" href={s.recordingUrl} target="_blank" rel="noreferrer"><PlayCircle size={14} /> Recording</a>}
        </div>
      </div>
      {!s.over && !s.live && s.status === 'scheduled' && s.mode !== 'offline' && (
        <div className="small muted" style={{ marginTop: 8 }}>The Join button appears 15 minutes before the start{viewer === 'parent' ? ' (in your child’s portal too)' : ''}.</div>
      )}
    </div>
  )
}

export default function MySeminars() {
  const { api, viewer } = useScope()
  const state = useApi(`${api}/seminars`)
  const [run, busy] = useAction()
  const toggle = async (s) => {
    const r = await run(() => http.post(`${api}/seminars/${s._id}/register`), s.registered ? 'Registration cancelled.' : 'You are registered.')
    if (r) state.reload()
  }
  return (
    <>
      <PageHead title="Seminars & Live Classes" subtitle="Talks, workshops and live classes for you. Register, then join from here when it starts." />
      <Async state={state}>{(rows) => {
        if (!rows.length) return <Empty icon={Video} text="No seminars announced yet." />
        const upcoming = rows.filter((s) => !s.over)
        const past = rows.filter((s) => s.over).reverse()
        return (
          <div className="stack">
            {upcoming.map((s) => <SeminarCard key={s._id} s={s} onToggle={toggle} busy={busy} viewer={viewer} />)}
            {!upcoming.length && <Empty icon={Video} text="Nothing coming up right now." />}
            {past.length > 0 && <div className="small muted" style={{ marginTop: 8 }}>Earlier</div>}
            {past.map((s) => <SeminarCard key={s._id} s={s} onToggle={toggle} busy={busy} viewer={viewer} />)}
          </div>
        )
      }}</Async>
    </>
  )
}
