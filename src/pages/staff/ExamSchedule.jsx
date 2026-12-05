import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, CalendarPlus, Pencil, Printer, Wand2 } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { fmtDate, timeRange, today, weekday } from '../../lib/format.js'
import { Async, BatchSelect, Badge, Confirm, Empty, Field, Modal, PageHead, Segmented, useAction, useApi, useToast } from '../../components/ui.jsx'
import { DateSheetDoc } from '../../components/ExamDocs.jsx'

const nextWeek = () => {
  const d = new Date()
  d.setDate(d.getDate() + 7)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Makes the date sheet of one exam: one paper a day from a start date, with a preview before saving.
function AutoScheduleModal({ exam, onClose, onSaved }) {
  const [form, setForm] = useState({ from: exam.date || nextWeek(), start: '10:00', end: '', gap: 0, room: '', skipSundays: true })
  const [preview, setPreview] = useState({ loading: true })
  const [run, busy] = useAction()
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      api.post(`/exams/${exam._id}/auto-schedule`, { ...form, dryRun: true })
        .then((data) => live && setPreview({ data }), (error) => live && setPreview({ error: error.message }))
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [exam._id, form])

  const save = async () => {
    const r = await run(() => api.post(`/exams/${exam._id}/auto-schedule`, form), `Date sheet made for ${exam.name} (${exam.batch?.name}).`)
    if (r) onSaved()
  }
  const papers = preview.data ? [...preview.data.subjects].sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`)) : []
  return (
    <Modal size="lg" title={`Date sheet: ${exam.name} · ${exam.batch?.name || ''}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !preview.data}>Save date sheet</button></>}>
      <div className="form-grid">
        <Field label="First paper on"><input className="input" type="date" value={form.from} onChange={set('from')} /></Field>
        <Field label="Days off between papers" hint="0 = one paper every day"><input className="input" type="number" min={0} max={7} value={form.gap} onChange={set('gap')} /></Field>
        <Field label="Starts at"><input className="input" type="time" value={form.start} onChange={set('start')} /></Field>
        <Field label="Ends at" hint="Empty = by marks (25 → 1 h, 50 → 2 h, 100 → 3 h)"><input className="input" type="time" value={form.end} onChange={set('end')} /></Field>
        <Field label="Room" hint="Optional, for every paper"><input className="input" value={form.room} onChange={set('room')} placeholder="e.g. Hall A" /></Field>
        <label className="check" style={{ alignSelf: 'end', paddingBottom: 10 }}><input type="checkbox" checked={form.skipSundays} onChange={set('skipSundays')} /> No papers on Sundays</label>
      </div>
      <p className="small muted" style={{ margin: '10px 0' }}>Holidays on the academic calendar and days this class already has a paper are skipped. Papers that already have a date are kept.</p>
      {preview.loading && <div className="row text-2"><span className="spinner" /> Working out the dates…</div>}
      {preview.error && <div className="alert alert-error">{preview.error}</div>}
      {preview.data && (
        <>
          {preview.data.skipped.length > 0 && <div className="alert alert-info mb small">Skipped for holidays: {preview.data.skipped.join('; ')}</div>}
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Date</th><th>Day</th><th>Subject</th><th>Time</th><th className="num">Max</th><th>Room</th></tr></thead>
              <tbody>{papers.map((p) => (
                <tr key={p._id || p.name}>
                  <td className="nowrap">{fmtDate(p.date)}</td><td>{weekday(p.date)}</td><td className="cell-title">{p.name}</td>
                  <td className="nowrap mono">{timeRange(p)}</td><td className="num">{p.maxMarks}</td><td>{p.room || '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  )
}

// Exams whose papers still have no date, with one-click scheduling.
function Unscheduled({ list, onChanged }) {
  const [open, setOpen] = useState(null)
  const [all, setAll] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [run, busy] = useAction()
  const toast = useToast()
  const shown = showAll ? list : list.slice(0, 5)

  const scheduleAll = async () => {
    let done = 0
    const failed = []
    await run(async () => {
      for (const exam of list) {
        try {
          await api.post(`/exams/${exam._id}/auto-schedule`, { from: exam.date || nextWeek() })
          done++
        } catch (error) {
          failed.push(`${exam.name} (${exam.batch?.name}): ${error.message}`)
        }
      }
    })
    setAll(false)
    toast(failed.length ? `${done} date sheet(s) made. Not done: ${failed.join('; ')}` : `${done} date sheet(s) made.`, failed.length ? 'error' : undefined)
    onChanged()
  }

  return (
    <div className="card mb no-print">
      <div className="card-head">
        <h2><AlertTriangle size={16} style={{ color: 'var(--warn)' }} /> Not on the date sheet yet <Badge tone="warn">{list.length} exam{list.length > 1 ? 's' : ''}</Badge></h2>
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => setAll(true)}><Wand2 size={14} /> Schedule all automatically</button>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Exam</th><th>Class / batch</th><th>Exam date</th><th>Papers without a date</th><th /></tr></thead>
          <tbody>{shown.map((u) => (
            <tr key={u._id}>
              <td className="cell-title">{u.name}{u.term && <div className="cell-sub">{u.term}</div>}</td>
              <td>{u.batch?.name}</td>
              <td className="nowrap">{u.date ? fmtDate(u.date) : <span className="muted">—</span>}</td>
              <td><span className="small text-2">{u.missing.length === u.papers ? `All ${u.papers}` : `${u.missing.length} of ${u.papers}`}: {u.missing.join(', ')}</span></td>
              <td className="right nowrap">
                <button className="btn btn-sm" onClick={() => setOpen(u)}><CalendarPlus size={13} /> Make date sheet</button>
                <Link className="btn btn-ghost btn-icon btn-sm" to={`/exams/${u._id}`} title="Open the exam" aria-label={`Open ${u.name}`}><Pencil size={14} /></Link>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {list.length > 5 && <div className="card-pad" style={{ paddingTop: 8 }}><button className="btn btn-ghost btn-sm" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${list.length}`}</button></div>}
      {open && <AutoScheduleModal exam={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); onChanged() }} />}
      {all && <Confirm
        danger={false} confirmLabel="Schedule all" busy={busy}
        text={`Every paper without a date gets one: each exam from its own exam date (or next week if it has none), one paper a day at 10:00, Sundays and calendar holidays skipped. ${list.length} exam(s). You can change any paper afterwards.`}
        onClose={() => setAll(false)} onConfirm={scheduleAll}
      />}
    </div>
  )
}

// Date sheet across every exam: class-wise sheets to hand out, or one day-wise list with clashes.
export default function ExamSchedule() {
  const [batch, setBatch] = useState('')
  // Opens on what is coming up; clear the dates to see past exams too.
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState('')
  const [view, setView] = useState('class')
  const state = useApi(`/exams/schedule${qs({ batch, from, to })}`)

  // One sheet per exam (an exam belongs to one class), earliest first.
  const sheets = useMemo(() => {
    const map = new Map()
    for (const r of state.data?.rows || []) {
      const key = String(r.exam._id)
      if (!map.has(key)) map.set(key, { exam: r.exam, batch: r.batch, papers: [] })
      map.get(key).papers.push(r.paper)
    }
    return [...map.values()].sort((a, b) => a.papers[0].date.localeCompare(b.papers[0].date) || (a.batch?.name || '').localeCompare(b.batch?.name || ''))
  }, [state.data])

  return (
    <>
      <div className="row mb no-print"><Link to="/exams" className="btn btn-ghost btn-sm"><ArrowLeft size={15} /> Examinations</Link></div>
      <div className="no-print">
        <PageHead title="Date sheet" subtitle="Class-wise date sheets to print and hand out, or every paper day by day. Same class, room or invigilator at the same time is flagged as a clash.">
          <button className="btn" onClick={() => window.print()}><Printer size={15} /> Print</button>
        </PageHead>
      </div>
      <div className="filters no-print">
        <Segmented options={[{ value: 'class', label: 'Class-wise' }, { value: 'day', label: 'Day-wise' }]} value={view} onChange={setView} />
        <BatchSelect value={batch} onChange={setBatch} />
        <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" title="From" />
        <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" title="To" />
        {(from || to) ? <button className="btn btn-ghost btn-sm" onClick={() => { setFrom(''); setTo('') }}>Show past exams too</button>
          : <button className="btn btn-ghost btn-sm" onClick={() => setFrom(today())}>Upcoming only</button>}
      </div>
      <Async state={state}>{({ rows, unscheduled, institute }) => {
        const clashes = rows.filter((r) => r.clashes.length).length
        let lastDate = null
        return (
          <>
            {clashes > 0 && <div className="alert alert-error mb no-print"><AlertTriangle size={15} /> {clashes} paper(s) clash. See the Day-wise view, then open the exam and change the time, room or invigilator.</div>}
            {unscheduled.length > 0 && <Unscheduled list={unscheduled} onChanged={state.reload} />}
            {!rows.length ? (
              <div className="card"><Empty text={unscheduled.length ? 'No papers have a date yet. Use “Make date sheet” above, or “Schedule all automatically”.' : from ? 'No papers from this date on. Press “Show past exams too” to see earlier date sheets.' : 'No papers scheduled in this range.'} /></div>
            ) : view === 'class' ? (
              <div className="doc-stack">
                {sheets.map((s) => <DateSheetDoc key={s.exam._id} exam={s.exam} batch={s.batch} papers={s.papers} institute={institute} />)}
              </div>
            ) : (
              <div className="card">
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Date</th><th>Time</th><th>Class / batch</th><th>Exam</th><th>Subject</th><th className="num">Max</th><th>Room</th><th>Invigilator</th></tr></thead>
                    <tbody>{rows.map((r) => {
                      const first = r.paper.date !== lastDate
                      lastDate = r.paper.date
                      return (
                        <tr key={`${r.exam._id}-${r.paper._id}`} className={r.clashes.length ? 'clash-row' : ''} style={first ? { borderTop: '2px solid var(--border-strong, var(--border))' } : undefined}>
                          <td className="nowrap">{first ? <><strong>{fmtDate(r.paper.date)}</strong><div className="cell-sub">{weekday(r.paper.date)}{r.paper.date === today() ? ' · today' : ''}</div></> : null}</td>
                          <td className="nowrap mono">{timeRange(r.paper)}</td>
                          <td>{r.batch?.name}</td>
                          <td><Link to={`/exams/${r.exam._id}`}>{r.exam.name}</Link>{r.exam.admitCards && <div><Badge tone="info">Admit cards out</Badge></div>}</td>
                          <td className="cell-title">{r.paper.name}{r.clashes.map((c) => <div key={c} className="small" style={{ color: 'var(--bad-text)' }}>{c}</div>)}</td>
                          <td className="num">{r.paper.maxMarks}</td>
                          <td>{r.paper.room || '—'}</td>
                          <td>{r.paper.invigilator?.name || '—'}</td>
                        </tr>
                      )
                    })}</tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )
      }}</Async>
    </>
  )
}
