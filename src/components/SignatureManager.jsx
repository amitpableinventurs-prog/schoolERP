// Signature pictures (per signatory title) and the institute seal printed on certificates.
import { useEffect, useRef, useState } from 'react'
import { Eraser, ImagePlus, PenLine, Plus, Stamp, Trash2 } from 'lucide-react'
import { api } from '../lib/api.js'
import { fileUrl, inkOnly, uploadFile } from '../lib/files.js'
import { Loading, Modal, useAction, useToast } from './ui.jsx'

// Sign with the mouse, finger or stylus. Hands back a PNG file.
function DrawPad({ onDone, onCancel }) {
  const canvas = useRef(null)
  const drawing = useRef(false)
  const [empty, setEmpty] = useState(true)

  useEffect(() => {
    const c = canvas.current
    const ratio = window.devicePixelRatio || 1
    c.width = c.clientWidth * ratio
    c.height = c.clientHeight * ratio
    const ctx = c.getContext('2d')
    ctx.scale(ratio, ratio)
    ctx.lineWidth = 2.6
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#13235b'
  }, [])

  const point = (e) => {
    const r = canvas.current.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const down = (e) => {
    e.preventDefault()
    canvas.current.setPointerCapture(e.pointerId)
    drawing.current = true
    const ctx = canvas.current.getContext('2d')
    ctx.beginPath()
    ctx.moveTo(...point(e))
    ctx.lineTo(...point(e))
    ctx.stroke()
    setEmpty(false)
  }
  const move = (e) => {
    if (!drawing.current) return
    const ctx = canvas.current.getContext('2d')
    ctx.lineTo(...point(e))
    ctx.stroke()
  }
  const up = () => { drawing.current = false }
  const clear = () => {
    const c = canvas.current
    c.getContext('2d').clearRect(0, 0, c.width, c.height)
    setEmpty(true)
  }
  const done = () => canvas.current.toBlob((blob) => blob && onDone(new File([blob], 'signature.png', { type: 'image/png' })), 'image/png')

  return (
    <div className="stack" style={{ gap: 8 }}>
      <canvas ref={canvas} className="sign-pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn-sm btn-primary" onClick={done} disabled={empty}>Use this signature</button>
        <button type="button" className="btn btn-sm" onClick={clear}><Eraser size={13} /> Clear</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

function ImageSlot({ value, onChange, label, seal }) {
  const input = useRef(null)
  const [busy, setBusy] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const toast = useToast()
  const upload = async (file) => {
    setBusy(true)
    try {
      onChange((await uploadFile(file, 'signature'))._id)
    } catch (error) {
      toast(error.message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const pick = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) upload(file)
  }
  if (drawing) return <DrawPad onCancel={() => setDrawing(false)} onDone={async (file) => { setDrawing(false); upload(await inkOnly(file)) }} />
  return (
    <div className="row" style={{ gap: 10, alignItems: 'center' }}>
      <div className={`sign-box ${seal ? 'seal' : ''}`}>{value ? <img src={fileUrl(value)} alt={label} /> : <span className="small muted">{seal ? 'No seal' : 'No signature'}</span>}</div>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn-sm" onClick={() => input.current?.click()} disabled={busy}><ImagePlus size={13} /> {busy ? 'Uploading…' : value ? 'Change' : 'Upload photo'}</button>
        {!seal && <button type="button" className="btn btn-sm" onClick={() => setDrawing(true)} disabled={busy}><PenLine size={13} /> Draw</button>}
        {value && <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => onChange(null)} aria-label={`Remove ${label}`}><Trash2 size={13} /></button>}
      </div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={pick} />
    </div>
  )
}

export function SignatureManager({ onClose, onSaved }) {
  const [form, setForm] = useState(null)
  const [run, busy] = useAction()
  useEffect(() => {
    api.get('/certificates/signatures').then(({ signatures, seal, titles }) => {
      const have = new Set(signatures.map((s) => s.title.toLowerCase()))
      setForm({ seal, rows: [...signatures, ...titles.filter((t) => !have.has(t.toLowerCase())).map((title) => ({ title, name: '', image: null }))] })
    })
  }, [])
  const setRow = (i, patch) => setForm({ ...form, rows: form.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const save = async () => {
    const signatures = form.rows.filter((r) => r.title.trim() && (r.image || r.name?.trim()))
    if (await run(() => api.put('/certificates/signatures', { signatures, seal: form.seal || null }), 'Signatures saved.')) onSaved?.()
  }
  return (
    <Modal title="Signatures & seal" size="lg" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !form}>Save</button></>}>
      {!form ? <Loading /> : (
        <div className="stack">
          <p className="text-2 small">
            Each signature prints above the matching signatory title of a template (e.g. “Principal”). Sign with a dark pen on white paper and upload a photo — the paper is removed automatically — or draw it here.
            Certificates keep the signatures they were issued with, so changing one later does not alter old certificates.
          </p>
          <div className="sign-rows">
            {form.rows.map((r, i) => (
              <div key={i} className="sign-row">
                <div className="stack" style={{ gap: 6 }}>
                  <input className="input" value={r.title} onChange={(e) => setRow(i, { title: e.target.value })} placeholder="Title, e.g. Principal" aria-label="Signatory title" />
                  <input className="input" value={r.name || ''} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="Name printed below (optional)" aria-label="Name" />
                </div>
                <ImageSlot value={r.image} onChange={(image) => setRow(i, { image })} label={`Signature of ${r.title}`} />
                <button type="button" className="btn btn-sm btn-ghost btn-icon btn-danger" onClick={() => setForm({ ...form, rows: form.rows.filter((_, j) => j !== i) })} aria-label="Remove row"><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
          <div><button type="button" className="btn btn-sm" onClick={() => setForm({ ...form, rows: [...form.rows, { title: '', name: '', image: null }] })}><Plus size={14} /> Add signatory</button></div>
          <div className="sign-row">
            <div><strong className="row" style={{ gap: 6 }}><Stamp size={15} /> Institute seal</strong><div className="small muted">Round stamp, printed beside the last signature.</div></div>
            <ImageSlot value={form.seal} onChange={(seal) => setForm({ ...form, seal })} label="Institute seal" seal />
            <span />
          </div>
        </div>
      )}
    </Modal>
  )
}
