import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import QRCode from 'qrcode'
import { Check, Copy, Cpu, ExternalLink, Info, Pencil, Plus, Power, RefreshCw, RotateCcw, ScanFace, Send, Trash2, Users } from 'lucide-react'
import { api } from '../../lib/api.js'
import { myWings, useAuth } from '../../lib/auth.jsx'
import { fmtDateTime, timeAgo, today } from '../../lib/format.js'
import { Async, Badge, Confirm, Empty, Field, Modal, PageHead, useAction, useApi, useToast, WingBadges, WingPicker } from '../../components/ui.jsx'

const kioskUrl = (token) => `${window.location.origin}/kiosk/${token}`

function StatusBadge({ d }) {
  if (d.status === 'pending') return <Badge tone="warn">Waiting for approval</Badge>
  if (d.status === 'disabled') return <Badge>Switched off</Badge>
  return d.online ? <Badge tone="good">Online</Badge> : <Badge tone="bad">{d.lastSeenAt ? 'Offline' : 'Never connected'}</Badge>
}

function DeviceForm({ device, kind, onClose, onSaved }) {
  const { user } = useAuth()
  const editing = Boolean(device?._id)
  const [form, setForm] = useState({
    name: device?.name && !device.name.startsWith('New machine') ? device.name : '',
    serialNo: device?.serialNo || '',
    location: device?.location || '',
    acceptFrom: device?.acceptFrom || today(),
    wings: device?.wings || [],
    status: device?.status === 'disabled' ? 'disabled' : 'active',
  })
  const [run, busy] = useAction()
  const isKiosk = (device?.kind || kind) === 'kiosk'
  const submit = async (e) => {
    e.preventDefault()
    const body = { ...form, kind: device?.kind || kind }
    const saved = await run(() => (editing && device.status !== 'pending' ? api.put(`/biometric/devices/${device._id}`, body) : api.post('/biometric/devices', body)), editing ? 'Saved.' : isKiosk ? 'Kiosk added.' : 'Machine added.')
    if (saved) onSaved(saved)
  }
  const title = device?.status === 'pending' ? 'Approve machine' : editing ? `Edit ${device.name}` : isKiosk ? 'Add face kiosk' : 'Add attendance machine'
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="device-form" disabled={busy}>{device?.status === 'pending' ? 'Approve' : 'Save'}</button></>}>
      <form id="device-form" className="form-grid" onSubmit={submit}>
        <Field label="Name" hint={isKiosk ? 'e.g. Staff room tablet' : 'e.g. Main gate'}><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus /></Field>
        <Field label="Location"><input className="input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Ground floor, reception…" /></Field>
        {!isKiosk && (
          <>
            <Field label="Serial number (SN)" hint="On the label, or Menu → System Info → Device Info">
              <input className="input mono" value={form.serialNo} onChange={(e) => setForm({ ...form, serialNo: e.target.value.toUpperCase() })} required disabled={editing} placeholder="CQZ7233360123" />
            </Field>
            <Field label="Accept punches from" hint="Older punches stored in the machine are ignored">
              <input className="input" type="date" value={form.acceptFrom} onChange={(e) => setForm({ ...form, acceptFrom: e.target.value })} />
            </Field>
          </>
        )}
        <Field label="Wings" hint="Empty = whole institute" full>
          <WingPicker value={form.wings} onChange={(wings) => setForm({ ...form, wings })} allowed={myWings(user)} />
        </Field>
        {editing && device.status !== 'pending' && (
          <label className="check" style={{ gridColumn: '1 / -1' }}>
            <input type="checkbox" checked={form.status === 'disabled'} onChange={(e) => setForm({ ...form, status: e.target.checked ? 'disabled' : 'active' })} />
            Switch off (punches from it are ignored{isKiosk ? ', the kiosk link stops working' : ''})
          </label>
        )}
      </form>
    </Modal>
  )
}

function KioskLink({ device, onChanged }) {
  const [qr, setQr] = useState(null)
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [run, busy] = useAction()
  const url = kioskUrl(device.token)
  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 200 }).then(setQr, () => setQr(null)) }, [url])
  const copy = async () => {
    await navigator.clipboard?.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="row" style={{ gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      {qr && <img src={qr} alt="QR code of the kiosk link" width={110} height={110} style={{ borderRadius: 8, border: '1px solid var(--border)' }} />}
      <div className="stack" style={{ gap: 8, minWidth: 0, flex: 1 }}>
        <code className="small" style={{ wordBreak: 'break-all' }}>{url}</code>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button className="btn btn-sm" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}</button>
          <a className="btn btn-sm" href={url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open</a>
          <button className="btn btn-sm btn-ghost" onClick={() => setConfirm(true)}><RotateCcw size={13} /> New link</button>
        </div>
        <span className="small muted">Open this on the tablet / PC with a camera (Chrome, https). Scan the QR with the tablet to open it quickly. Anyone with the link can use the kiosk, so keep it on the device only.</span>
      </div>
      {confirm && <Confirm danger={false} confirmLabel="Make new link" text="The current kiosk link will stop working. Open the new link on the kiosk tablet afterwards." busy={busy} onClose={() => setConfirm(false)} onConfirm={async () => {
        const d = await run(() => api.post(`/biometric/devices/${device._id}/token`), 'New kiosk link made.')
        setConfirm(false)
        if (d) onChanged()
      }} />}
    </div>
  )
}

function MachineDetails({ id, onClose, onChanged }) {
  const state = useApi(`/biometric/devices/${id}`)
  const [run, busy] = useAction()
  const toast = useToast()
  const act = async (action) => {
    const r = await run(() => api.post(`/biometric/devices/${id}/command`, { action }))
    if (r) {
      toast(r.message)
      state.reload()
      onChanged()
    }
  }
  return (
    <Modal size="lg" title="Machine details" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <Async state={state}>{(d) => (
        <div className="stack">
          <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div><strong>{d.name}</strong> <span className="mono small muted">SN {d.serialNo}</span></div>
            <StatusBadge d={d} />
          </div>
          <div className="grid grid-4">
            <div><div className="small muted">Last seen</div><strong>{d.lastSeenAt ? timeAgo(d.lastSeenAt) : 'Never'}</strong>{d.lastIp && <div className="small muted mono">{d.lastIp}</div>}</div>
            <div><div className="small muted">Users / fingerprints</div><strong>{d.info?.users ?? d.info?.UserCount ?? '—'} / {d.info?.fingerprints ?? d.info?.FPCount ?? '—'}</strong></div>
            <div><div className="small muted">Punches in memory</div><strong>{d.info?.logs ?? d.info?.TransactionCount ?? '—'}</strong></div>
            <div><div className="small muted">Firmware</div><strong className="small">{d.info?.firmware || d.info?.FWVersion || '—'}</strong>{d.legacy && <div className="small muted">older command format</div>}</div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-sm btn-primary" disabled={busy || d.status !== 'active'} onClick={() => act('push-users')}><Users size={13} /> Send names to machine</button>
            <button className="btn btn-sm" disabled={busy || d.status !== 'active'} onClick={() => act('resync')}><RefreshCw size={13} /> Upload all punches again</button>
            <button className="btn btn-sm" disabled={busy || d.status !== 'active'} onClick={() => act('info')}><Info size={13} /> Refresh details</button>
            <button className="btn btn-sm" disabled={busy || d.status !== 'active'} onClick={() => act('reboot')}><Power size={13} /> Restart</button>
            {d.queued > 0 && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act('clear')}>Cancel {d.queued} waiting</button>}
          </div>
          <p className="small muted" style={{ margin: 0 }}>&quot;Send names&quot; adds every person with a machine ID to the machine, so you only enrol their finger / face there under that ID (Menu → User Mgt → find the ID → Edit → FP / Face). Nothing already on the machine is deleted.</p>
          {d.unknownIds.length > 0 && (
            <div className="card">
              <div className="card-head"><h2>IDs on this machine not linked to anyone</h2><Link className="btn btn-sm" to="/biometric/punches?type=unknown">Link them</Link></div>
              <div className="table-wrap"><table className="table"><thead><tr><th>Machine ID</th><th>Name on machine</th><th className="num">Punches</th><th>Last</th></tr></thead>
                <tbody>{d.unknownIds.slice(0, 30).map((u) => <tr key={u.bioId}><td className="mono">{u.bioId}</td><td>{u.machineName || <span className="muted">—</span>}</td><td className="num">{u.count}</td><td className="small">{fmtDateTime(u.last)}</td></tr>)}</tbody>
              </table></div>
            </div>
          )}
          <div className="card">
            <div className="card-head"><h2>Commands</h2><span className="small muted">{d.queued} waiting · {d.failed} failed</span></div>
            {d.commands.length ? (
              <div className="table-wrap" style={{ maxHeight: 300 }}><table className="table"><thead><tr><th>#</th><th>Command</th><th>Status</th><th>When</th></tr></thead>
                <tbody>{d.commands.map((c) => (
                  <tr key={c.id}>
                    <td className="mono small">{c.id}</td>
                    <td className="small">{c.label || c.cmd.split('\t')[0]}</td>
                    <td>{c.status === 'done' ? <Badge tone="good">Done</Badge> : c.status === 'failed' ? <Badge tone="bad" title={c.result}>Failed</Badge> : c.status === 'sent' ? <Badge tone="info">Sent ({c.tries})</Badge> : <Badge tone="warn">Waiting</Badge>}</td>
                    <td className="small">{fmtDateTime(c.doneAt || c.sentAt)}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="No commands sent yet." />}
          </div>
        </div>
      )}</Async>
    </Modal>
  )
}

// A page opened on this PC (localhost) or by LAN IP: the machine must use the PC's
// network address and the API's own port, not what the browser shows.
const isLocalHost = (h) => h === 'localhost' || h === '127.0.0.1' || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h)

function SetupGuide() {
  const local = isLocalHost(window.location.hostname)
  const info = useApi(local ? '/biometric/connect-info' : null)
  const https = !local && window.location.protocol === 'https:'
  const lanIps = info.data?.lanIps || []
  const host = local ? (lanIps[0] || 'this PC\'s IP address') : window.location.hostname
  const port = local ? String(info.data?.port || 5188) : window.location.port || (https ? '443' : '80')
  return (
    <div className="card mb">
      <div className="card-head"><h2>Connect an eSSL / ZKTeco machine (free, no software)</h2></div>
      <div className="card-pad">
        <ol className="small text-2" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9 }}>
          <li>The machine needs a network connection (LAN cable or Wi-Fi) and <strong>ADMS / Cloud Server</strong> support - most eSSL (K-series, X990, MB160, uFace) and ZKTeco machines have it.{local && ' It must be on the same network (router) as this PC.'}</li>
          <li>On the machine: <strong>Menu → Comm. → Cloud Server Setting</strong> (or <em>ADMS</em>).</li>
          <li>Server address: <code>{host}</code> · Server port: <code>{port}</code> · Enable Domain Name: <strong>{local ? 'OFF (it is an IP address)' : 'ON'}</strong> · HTTPS: <strong>{https ? 'ON (if the machine offers it)' : 'OFF'}</strong> · Proxy: OFF.</li>
          <li>Add the machine below with its serial number (or approve it when it shows up as &quot;waiting for approval&quot;).</li>
          <li>Give everyone a machine ID under <Link to="/biometric/people">Enrolment</Link>, press <strong>Send names to machine</strong>, then enrol each finger / face on the machine under that ID.</li>
        </ol>
        {local && (
          <p className="small muted" style={{ margin: '10px 0 0' }}>
            This server runs on this PC{lanIps.length > 1 ? ` (its addresses: ${lanIps.join(', ')} - use the one on the machine's network)` : ''}. Allow port <code>{port}</code> through Windows Firewall
            (run once as administrator: <code>netsh advfirewall firewall add rule name=&quot;Smart Campus attendance&quot; dir=in action=allow protocol=TCP localport={port}</code>),
            keep this PC on during school hours, and give it a fixed IP in the router so the address does not change. For machines in other branches, use the live website address instead.
          </p>
        )}
        {https && <p className="small muted" style={{ margin: '10px 0 0' }}>Machines without HTTPS must reach this site over plain http (port 80). If your hosting forces https for every address, ask it to allow http for <code>/iclock</code>, or use a machine with HTTPS.</p>}
      </div>
    </div>
  )
}

export default function BiometricDevices() {
  const state = useApi('/biometric/devices')
  const [form, setForm] = useState(null) // { kind } or { device }
  const [details, setDetails] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [run, busy] = useAction()
  const list = state.data || []
  const pending = list.filter((d) => d.status === 'pending')
  const machines = list.filter((d) => d.status !== 'pending' && d.kind === 'essl')
  const kiosks = list.filter((d) => d.kind === 'kiosk')

  return (
    <>
      <PageHead title="Machines & Kiosks" subtitle="Fingerprint / face machines that push punches to this site, and face-recognition kiosks on a tablet or PC.">
        <button className="btn" onClick={() => setForm({ kind: 'kiosk' })}><ScanFace size={14} /> Add face kiosk</button>
        <button className="btn btn-primary" onClick={() => setForm({ kind: 'essl' })}><Plus size={14} /> Add machine</button>
      </PageHead>
      <Async state={state}>{() => (
        <>
          {pending.map((d) => (
            <div key={d._id} className="alert alert-info row between mb" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span><Cpu size={15} /> A machine with serial number <strong className="mono">{d.serialNo}</strong> is trying to connect{d.lastIp ? ` from ${d.lastIp}` : ''}. Approve it if it is yours.</span>
              <span className="row" style={{ gap: 6 }}>
                <button className="btn btn-sm btn-primary" onClick={() => setForm({ device: d })}>Approve</button>
                <button className="btn btn-sm btn-ghost" onClick={() => setDeleting(d)}>Ignore</button>
              </span>
            </div>
          ))}
          {!machines.length && <SetupGuide />}
          <div className="card mb">
            <div className="card-head"><h2><Cpu size={16} /> Attendance machines</h2>{machines.length > 0 && <span className="small muted">Machines check in every ~30 seconds</span>}</div>
            {machines.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Machine</th><th>Serial no.</th><th>Status</th><th>Users on machine</th><th>Wings</th><th /></tr></thead>
                  <tbody>{machines.map((d) => (
                    <tr key={d._id}>
                      <td><div className="cell-title">{d.name}</div><div className="cell-sub">{d.location || '—'}</div></td>
                      <td className="mono small">{d.serialNo}</td>
                      <td><StatusBadge d={d} />{d.lastSeenAt && <div className="cell-sub">{timeAgo(d.lastSeenAt)}</div>}{d.failed > 0 && <div className="cell-sub" style={{ color: 'var(--bad-text)' }}>{d.failed} command(s) failed</div>}</td>
                      <td className="small">{d.info?.users ?? d.info?.UserCount ?? '—'}{d.queued > 0 && <div className="cell-sub">{d.queued} update(s) waiting</div>}</td>
                      <td><WingBadges wings={d.wings} /></td>
                      <td className="right nowrap">
                        <button className="btn btn-sm" onClick={() => setDetails(d._id)}><Send size={13} /> Manage</button>
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setForm({ device: d })} aria-label="Edit"><Pencil size={14} /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setDeleting(d)} aria-label="Delete"><Trash2 size={14} /></button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <Empty text="No machine added yet." icon={Cpu} />}
          </div>
          {machines.length > 0 && <SetupGuide />}
          <div className="card">
            <div className="card-head"><h2><ScanFace size={16} /> Face kiosks</h2><span className="small muted">Any tablet / laptop with a camera - no hardware to buy</span></div>
            {kiosks.length ? (
              <div className="stack card-pad">
                {kiosks.map((d) => (
                  <div key={d._id} className="stack" style={{ gap: 10, paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
                    <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span><strong>{d.name}</strong>{d.location && <span className="muted small"> · {d.location}</span>} <WingBadges wings={d.wings} /></span>
                      <span className="row" style={{ gap: 6 }}>
                        <StatusBadge d={d} />
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setForm({ device: d })} aria-label="Edit"><Pencil size={14} /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setDeleting(d)} aria-label="Delete"><Trash2 size={14} /></button>
                      </span>
                    </div>
                    {d.status === 'active' && <KioskLink device={d} onChanged={state.reload} />}
                  </div>
                ))}
                <p className="small muted" style={{ margin: 0 }}>Enrol faces under <Link to="/biometric/people">Enrolment</Link>. The kiosk asks for a blink (photo check) and works best facing the light, about an arm&apos;s length from the camera.</p>
              </div>
            ) : <Empty text="No kiosk yet. A face kiosk turns any tablet or laptop with a camera into a face-recognition attendance point." icon={ScanFace} />}
          </div>
        </>
      )}</Async>
      {form && <DeviceForm device={form.device} kind={form.kind} onClose={() => setForm(null)} onSaved={(saved) => {
        setForm(null)
        state.reload()
        if (saved?.kind === 'essl' && !form.device) setDetails(saved._id)
      }} />}
      {details && <MachineDetails id={details} onClose={() => setDetails(null)} onChanged={state.reload} />}
      {deleting && <Confirm text={deleting.status === 'pending' ? `Ignore machine ${deleting.serialNo}? If it keeps trying it will show up again.` : `Delete "${deleting.name}"? Its punches stay in the log; the machine / kiosk stops being accepted.`} busy={busy} onClose={() => setDeleting(null)} onConfirm={async () => {
        if (await run(() => api.del(`/biometric/devices/${deleting._id}`), 'Removed.')) state.reload()
        setDeleting(null)
      }} />}
    </>
  )
}
