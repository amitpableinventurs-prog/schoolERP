/* eslint-disable react-refresh/only-export-components */
import { useState } from 'react'
import { Cpu, Fingerprint, Hand, ScanFace, Smartphone } from 'lucide-react'
import { qs } from '../lib/api.js'
import { Badge, BatchSelect, SearchInput, Segmented, useApi } from './ui.jsx'

export const CODE_LABEL = { P: 'Present', HD: 'Half day', A: 'Absent', L: 'Leave', H: 'Holiday', WO: 'Weekly off' }
const CODE_TONE = { P: 'good', HD: 'warn', A: 'bad', L: 'info', H: 'ai', WO: '' }

export function StaffCode({ code, short }) {
  if (!code) return <span className="muted small">—</span>
  return <Badge tone={CODE_TONE[code]}>{short ? code : CODE_LABEL[code]}</Badge>
}

const SOURCE = {
  device: { icon: Cpu, label: 'Machine' },
  face: { icon: ScanFace, label: 'Face kiosk' },
  phone: { icon: Smartphone, label: 'Phone' },
  manual: { icon: Hand, label: 'By hand' },
}
export function SourceBadge({ source, device, verify }) {
  const s = SOURCE[source] || { icon: Fingerprint, label: source }
  const Icon = s.icon
  return (
    <span className="row small" style={{ gap: 5 }} title={verify ? `Verified by ${verify}` : undefined}>
      <Icon size={13} /> {device || s.label}{verify && source === 'device' ? <span className="muted">· {verify}</span> : null}
    </span>
  )
}

export const minutes = (m) => (m == null ? '—' : m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`)

// Search a staff member or student (for manual punches and linking machine IDs).
export function PersonPicker({ value, onChange }) {
  const [type, setType] = useState(value?.type || 'staff')
  const [q, setQ] = useState('')
  const [batch, setBatch] = useState('')
  const ready = type === 'staff' || q.trim().length >= 2 || batch
  const state = useApi(ready ? `/biometric/people${qs({ type, q: q.trim() || undefined, batch: type === 'student' ? batch : undefined })}` : null, { skip: !ready })
  const people = (state.data?.people || []).slice(0, 50)
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Segmented value={type} onChange={(t) => { setType(t); onChange(null) }} options={[{ value: 'staff', label: 'Staff' }, { value: 'student', label: 'Student' }]} />
        {type === 'student' && <BatchSelect value={batch} onChange={setBatch} allLabel="Any class" />}
      </div>
      <SearchInput value={q} onChange={setQ} placeholder={type === 'staff' ? 'Search staff by name or ID…' : 'Search student by name / admission no…'} />
      <div className="pick-list" style={{ maxHeight: 220, overflow: 'auto' }}>
        {!ready && <div className="small muted" style={{ padding: 8 }}>Type at least 2 letters or choose a class.</div>}
        {ready && !state.loading && !people.length && <div className="small muted" style={{ padding: 8 }}>Nobody found.</div>}
        {people.map((p) => (
          <label key={p._id} className="check" style={{ padding: '6px 8px', background: value?.id === p._id ? 'var(--accent-soft)' : undefined, borderRadius: 6 }}>
            <input type="radio" name="person-pick" checked={value?.id === p._id} onChange={() => onChange({ type, id: p._id, name: p.name, bioId: p.bioId })} />
            <span><strong>{p.name}</strong> <span className="muted small">{type === 'staff' ? p.designation : `${p.batch?.name || ''} · ${p.admissionNo}`}{p.bioId ? ` · ID ${p.bioId}` : ''}</span></span>
          </label>
        ))}
      </div>
    </div>
  )
}
