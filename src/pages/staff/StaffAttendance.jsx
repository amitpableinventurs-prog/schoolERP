import { useState } from 'react'
import { Download, RotateCcw } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { monthName, today } from '../../lib/format.js'
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useApi } from '../../components/ui.jsx'
import { CODE_LABEL, minutes, SourceBadge, StaffCode } from '../../components/BiometricBits.jsx'

const STATUSES = [['P', 'Present'], ['HD', 'Half day'], ['A', 'Absent'], ['L', 'Leave']]

function NoteModal({ row, status, date, onClose, onSaved }) {
  const [note, setNote] = useState(row.record?.note || '')
  const [run, busy] = useAction()
  const save = async (e) => {
    e.preventDefault()
    if (await run(() => api.put('/staff-attendance', { staff: row.staff._id, date, status, note }), `${row.staff.name}: ${CODE_LABEL[status]}.`)) onSaved()
  }
  return (
    <Modal title={`${row.staff.name} - ${CODE_LABEL[status]}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="note-form" disabled={busy}>Save</button></>}>
      <form id="note-form" onSubmit={save} className="stack">
        <Field label="Note (optional)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={status === 'L' ? 'Casual leave, sick leave…' : 'Reason for the change'} autoFocus /></Field>
        <p className="small muted" style={{ margin: 0 }}>A status set by hand stays even if punches come in later. Use &quot;Auto&quot; to go back to what the punches say.</p>
      </form>
    </Modal>
  )
}

function Daily() {
  const [date, setDate] = useState(today())
  const state = useApi(`/staff-attendance${qs({ date })}`)
  const [editing, setEditing] = useState(null)
  const [run, busy] = useAction()
  const auto = async (row) => { if (await run(() => api.put('/staff-attendance', { staff: row.staff._id, date, status: 'auto' }), 'Back to automatic.')) state.reload() }

  return (
    <>
      <div className="filters"><Field label="Date"><input className="input" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></Field></div>
      <Async state={state}>{(d) => {
        const counts = {}
        for (const r of d.rows) counts[r.code || '—'] = (counts[r.code || '—'] || 0) + 1
        const late = d.rows.filter((r) => r.record?.lateMinutes > 0).length
        return d.rows.length ? (
          <>
            <div className="row mb" style={{ gap: 8, flexWrap: 'wrap' }}>
              {['P', 'HD', 'A', 'L', 'H', 'WO'].filter((c) => counts[c]).map((c) => <Badge key={c} tone={{ P: 'good', HD: 'warn', A: 'bad', L: 'info', H: 'ai' }[c]}>{counts[c]} {CODE_LABEL[c].toLowerCase()}</Badge>)}
              {late > 0 && <Badge tone="bad">{late} late</Badge>}
              {counts['—'] > 0 && <Badge>{counts['—']} {date === d.today ? 'not in yet / not tracked' : 'not tracked'}</Badge>}
            </div>
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Staff</th><th>Shift</th><th>Punches</th><th>In – Out</th><th>Worked</th><th>Status</th><th>Set by hand</th></tr></thead>
                  <tbody>{d.rows.map((r) => (
                    <tr key={r.staff._id}>
                      <td><div className="cell-title">{r.staff.name}</div><div className="cell-sub">{r.staff.designation}{r.staff.bioId ? ` · ID ${r.staff.bioId}` : ''}</div></td>
                      <td className="small">{r.shift.name}<div className="cell-sub">{r.shift.start}–{r.shift.end}</div></td>
                      <td className="small">{r.punches.length ? r.punches.map((p, i) => <div key={i} className="row" style={{ gap: 6 }}><span className="mono">{p.time}</span><SourceBadge source={p.source} /></div>) : <span className="muted">—</span>}</td>
                      <td className="mono small nowrap">
                        {r.record?.in ? `${r.record.in} – ${r.record.out || '…'}` : '—'}
                        {r.record?.lateMinutes > 0 && <div className="cell-sub" style={{ color: 'var(--bad-text)' }}>late {r.record.lateMinutes} min</div>}
                        {r.record?.earlyMinutes > 0 && <div className="cell-sub" style={{ color: 'var(--warn-text)' }}>left {r.record.earlyMinutes} min early</div>}
                      </td>
                      <td className="small">{minutes(r.record?.workedMinutes)}</td>
                      <td><StaffCode code={r.code} />{r.record?.manual && <div className="cell-sub">by {r.record.by || 'hand'}{r.record.note ? `: ${r.record.note}` : ''}</div>}</td>
                      <td className="nowrap">
                        <div className="att-btns">
                          {STATUSES.map(([v, label]) => (
                            <button key={v} type="button" title={label} className={`att-btn ${v} ${r.record?.manual && r.code === v ? 'on' : ''}`} disabled={busy} onClick={() => setEditing({ row: r, status: v })}>{v}</button>
                          ))}
                          {r.record?.manual && <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Back to automatic (from punches)" onClick={() => auto(r)} disabled={busy}><RotateCcw size={13} /></button>}
                        </div>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          </>
        ) : <Empty text="No active staff." />
      }}</Async>
      {editing && <NoteModal row={editing.row} status={editing.status} date={date} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); state.reload() }} />}
    </>
  )
}

function exportMonth(d) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = ['Staff', 'Designation', 'Machine ID', ...d.dates.map((x) => x.slice(8)), 'Present', 'Half day', 'Absent', 'Leave', 'Late', 'Loss of pay days']
  const lines = [head.map(esc).join(',')]
  for (const r of d.rows) {
    lines.push([r.staff.name, r.staff.designation, r.staff.bioId, ...d.dates.map((x) => {
      const day = r.days[x]
      return day.code ? `${day.code}${day.in ? ` ${day.in}${day.out ? `-${day.out}` : ''}` : ''}` : ''
    }), r.totals.P, r.totals.HD, r.totals.A, r.totals.L, r.totals.late, r.tracked ? r.totals.lop : ''].map(esc).join(','))
  }
  // The byte-order mark makes Excel read the names as UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv' }))
  Object.assign(document.createElement('a'), { href: url, download: `staff-attendance-${d.month}.csv` }).click()
  URL.revokeObjectURL(url)
}

function Monthly() {
  const [month, setMonth] = useState(today().slice(0, 7))
  const state = useApi(`/staff-attendance/month${qs({ month })}`)
  return (
    <>
      <div className="filters row between" style={{ flexWrap: 'wrap' }}>
        <Field label="Month"><input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <button className="btn" disabled={!state.data?.rows?.length} onClick={() => exportMonth(state.data)}><Download size={14} /> Export CSV</button>
      </div>
      <Async state={state}>{(d) => (d.rows.length ? (
        <>
          <div className="card">
            <div className="card-head"><h2>{monthName(d.month)}</h2><span className="small muted">P present · HD half day · A absent · L leave · H holiday · WO weekly off</span></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr>
                  <th>Staff</th>
                  {d.dates.map((x) => <th key={x} className="att-cell">{x.slice(8)}</th>)}
                  <th className="num">P</th><th className="num">HD</th><th className="num">A</th><th className="num">L</th><th className="num">Late</th><th className="num" title="Loss-of-pay days used by payroll">LOP</th>
                </tr></thead>
                <tbody>{d.rows.map((r) => (
                  <tr key={r.staff._id}>
                    <td className="nowrap"><div className="cell-title">{r.staff.name}</div>{!r.tracked && <div className="cell-sub">not using biometrics</div>}</td>
                    {d.dates.map((x) => {
                      const day = r.days[x]
                      return <td key={x} className={`att-cell ${day.code} ${day.late ? 'late' : ''}`} title={`${x}: ${CODE_LABEL[day.code] || '—'}${day.in ? ` · ${day.in}${day.out ? `–${day.out}` : ''}` : ''}${day.late ? ` · late ${day.late} min` : ''}${day.manual ? ' · set by hand' : ''}`}>{day.code || '·'}</td>
                    })}
                    <td className="num">{r.totals.P}</td>
                    <td className="num">{r.totals.HD}</td>
                    <td className="num">{r.totals.A}</td>
                    <td className="num">{r.totals.L}</td>
                    <td className="num">{r.totals.late}</td>
                    <td className="num"><strong>{r.tracked ? r.totals.lop : '—'}</strong></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
          <p className="small muted mt">Loss of pay = absent days + ½ per half day{d.latesPerHalfDay ? ` + ½ day for every ${d.latesPerHalfDay} late marks` : ''}. Payroll can use it when generating payslips. A red underline marks a late arrival.</p>
        </>
      ) : <Empty text="No active staff." />)}</Async>
    </>
  )
}

export default function StaffAttendance() {
  const [tab, setTab] = useState('daily')
  return (
    <>
      <PageHead title="Staff Attendance" subtitle="Worked out from biometric punches; set leave or corrections by hand." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'daily', label: 'Daily register' }, { value: 'monthly', label: 'Monthly report' }]} />
      <div className="mt">{tab === 'daily' ? <Daily /> : <Monthly />}</div>
    </>
  )
}
