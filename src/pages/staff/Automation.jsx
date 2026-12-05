import { useState } from 'react'
import { Bell, CheckCheck, Plug, Play, Save, Send, SkipForward, Zap } from 'lucide-react'
import { api, qs } from '../../lib/api.js'
import { useAuth } from '../../lib/auth.jsx'
import { fmtDateTime, waLink } from '../../lib/format.js'
import { Async, Badge, Empty, Field, Modal, PageHead, Segmented, StatusBadge, Tabs, useAction, useApi, WhatsAppIcon } from '../../components/ui.jsx'

const RULE_LABEL = {
  fee_reminder: 'Fee reminder', absent_alert: 'Absent alert', low_attendance: 'Low attendance', lead_followup: 'Lead follow-up',
  birthday_wish: 'Birthday', exam_result: 'Exam result', test_result: 'Test score', assignment_due: 'Assignment due',
}
const PLACEHOLDERS = {
  fee_reminder: '{guardian} {student} {installment} {amount} {dueText} {institute}',
  absent_alert: '{guardian} {student} {date} {batch} {institute}',
  low_attendance: '{guardian} {student} {pct} {threshold} {institute}',
  lead_followup: '{name} {course} {institute}',
  birthday_wish: '{student} {institute}',
  exam_result: '{guardian} {student} {percent} {grade} {rank} {exam} {institute}',
  test_result: '{guardian} {student} {score} {total} {test} {institute}',
  assignment_due: '{guardian} {student} {assignment} {subject} {due} {institute}',
}

function RuleCard({ rule, admin, onChanged }) {
  const [form, setForm] = useState({ enabled: rule.enabled, hour: rule.hour, config: rule.config })
  const [run, busy] = useAction()
  const dirty = JSON.stringify(form) !== JSON.stringify({ enabled: rule.enabled, hour: rule.hour, config: rule.config })
  const setConfig = (k, v) => setForm({ ...form, config: { ...form.config, [k]: v } })

  return (
    <div className="card card-pad stack">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div>
          <h2 className="row"><Zap size={16} /> {rule.name}</h2>
          <p className="small text-2" style={{ marginTop: 4 }}>{rule.description}</p>
        </div>
        <label className="check" title={admin ? '' : 'Only admins can change rules'}>
          <input type="checkbox" checked={form.enabled} disabled={!admin} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> {form.enabled ? 'On' : 'Off'}
        </label>
      </div>
      <Field label="Message template" hint={`Placeholders: ${PLACEHOLDERS[rule.key] || ''}`}>
        <textarea className="textarea small" value={form.config.template || ''} disabled={!admin} onChange={(e) => setConfig('template', e.target.value)} style={{ minHeight: 70 }} />
      </Field>
      <div className="row">
        <Field label="Runs daily after">
          <select className="select" value={form.hour} disabled={!admin} onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </Field>
        {rule.key === 'fee_reminder' && <>
          <Field label="Days before due"><input className="input" type="number" min="0" value={form.config.daysBefore ?? 3} disabled={!admin} onChange={(e) => setConfig('daysBefore', Number(e.target.value))} style={{ width: 90 }} /></Field>
          <Field label="Repeat overdue every (days)"><input className="input" type="number" min="1" value={form.config.repeatEveryDays ?? 3} disabled={!admin} onChange={(e) => setConfig('repeatEveryDays', Number(e.target.value))} style={{ width: 90 }} /></Field>
        </>}
        {rule.key === 'assignment_due' && (
          <Field label="Days before due"><input className="input" type="number" min="0" value={form.config.daysBefore ?? 1} disabled={!admin} onChange={(e) => setConfig('daysBefore', Number(e.target.value))} style={{ width: 90 }} /></Field>
        )}
      </div>
      <div className="row between">
        <span className="small muted">{rule.lastRunAt ? `Last run ${fmtDateTime(rule.lastRunAt)} — ${rule.lastResult}` : 'Not run yet'}</span>
        <div className="row">
          {admin && dirty && <button className="btn btn-sm" disabled={busy} onClick={async () => { if (await run(() => api.put(`/automation/rules/${rule.key}`, form), 'Rule saved.')) onChanged() }}><Save size={13} /> Save</button>}
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => { const r = await run(() => api.post(`/automation/rules/${rule.key}/run`)); if (r) { onChanged(r.summary) } }}><Play size={13} /> Run now</button>
        </div>
      </div>
    </div>
  )
}

function Rules({ onRan }) {
  const state = useApi('/automation/rules')
  const { user } = useAuth()
  const [run, busy] = useAction()
  const [last, setLast] = useState('')
  const admin = user.role === 'superadmin'
  const changed = (summary) => { if (summary) { setLast(summary); onRan() } state.reload() }
  return (
    <>
      <div className="row between mb">
        <div className="alert alert-info" style={{ flex: 1 }}>Rules run automatically once a day after their hour, and queue messages in the Outbox. Running a rule twice never sends duplicates.</div>
        {admin && <button className="btn btn-primary" disabled={busy} onClick={async () => { const r = await run(() => api.post('/automation/run-all')); if (r) changed(`${r.reduce((s, x) => s + x.queued, 0)} new messages queued across ${r.length} rules.`) }}><Play size={15} /> Run all now</button>}
      </div>
      {last && <div className="alert alert-ai mb">{last}</div>}
      <Async state={state}>{(rules) => (
        <div className="grid grid-2">{rules.map((r) => <RuleCard key={`${r.key}-${r.updatedAt}`} rule={r} admin={admin} onChanged={changed} />)}</div>
      )}</Async>
    </>
  )
}

/* ── WhatsApp Business API connection ── */

function WhatsAppSetup({ onClose }) {
  const state = useApi('/whatsapp')
  const [form, setForm] = useState(null)
  const [check, setCheck] = useState(null)
  const [templates, setTemplates] = useState(null)
  const [testPhone, setTestPhone] = useState('')
  const [pin, setPin] = useState('')
  const [run, busy] = useAction()
  const d = state.data
  const f = form || (d && { phoneNumberId: d.phoneNumberId, wabaId: d.wabaId, accessToken: '', appSecret: '', template: d.template, templateLang: d.templateLang, templateVars: d.templateVars, autoSend: d.autoSend })
  const set = (k) => (e) => setForm({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
  const loadTemplates = async () => { const t = await run(() => api.get('/whatsapp/templates')); if (t) setTemplates(t) }
  const save = async (e) => {
    e.preventDefault()
    if (!(await run(() => api.put('/whatsapp', f), 'WhatsApp settings saved.'))) return
    setForm(null)
    state.reload()
    const r = await run(() => api.post('/whatsapp/test'))
    setCheck(r)
    if (r) loadTemplates()
  }
  const pick = (t) => setForm({ ...f, template: t.name, templateLang: t.language, templateVars: t.vars })
  const createTemplate = async () => {
    const r = await run(() => api.post('/whatsapp/templates'), 'Template sent to Meta for approval. It is usually approved within minutes to a few hours.')
    if (r) loadTemplates()
  }
  const register = async () => { if (await run(() => api.post('/whatsapp/register', { pin }), 'Number registered for the Cloud API. Keep the PIN safe: it is now the number’s two-step verification PIN.')) setPin('') }
  const sendTest = async () => run(() => api.post('/whatsapp/send-test', { phone: testPhone }), 'Test message sent. Check WhatsApp on that phone.')
  const disconnect = async () => {
    if (await run(() => api.put('/whatsapp', { disconnect: true }), 'Disconnected.')) { setForm(null); setCheck(null); setTemplates(null); state.reload() }
  }
  const erp = templates?.find((t) => t.name === d?.erpTemplate)
  return (
    <Modal title="WhatsApp Business API" size="lg" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn btn-primary" form="wa-form" disabled={busy}>Save &amp; test</button></>}>
      <Async state={state}>{() => (
        <>
          <div className={`alert ${d.connected ? 'alert-success' : 'alert-info'} mb`}>
            {d.connected
              ? d.source === 'server' ? 'Connected through the server’s WhatsApp account (set in .env). Save your own below to send from your institute’s number.' : 'Connected to your WhatsApp Business number.'
              : 'Not connected. Messages are opened in WhatsApp by hand until you connect.'}
          </div>
          <ol className="small text-2 mb" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>At <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">developers.facebook.com</a> create a <strong>Business</strong> app and add <strong>WhatsApp</strong>.</li>
            <li>From <strong>WhatsApp → API Setup</strong> copy the <strong>Phone number ID</strong> and <strong>WhatsApp Business Account ID</strong>.</li>
            <li>For a token that does not expire: Business settings → <strong>System users</strong> → add one, assign the app, <strong>Generate token</strong> with <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.</li>
            <li>Parents get messages in an approved <strong>template</strong>. Press <strong>Create ERP template</strong> below, wait for Meta to approve it, then choose it.</li>
          </ol>
          <form id="wa-form" className="form-grid" onSubmit={save}>
            <Field label="Phone number ID *"><input className="input mono" value={f.phoneNumberId} onChange={set('phoneNumberId')} required={!d.connected || d.source === 'institute'} placeholder={d.source === 'server' ? 'From .env' : ''} /></Field>
            <Field label="WhatsApp Business Account ID"><input className="input mono" value={f.wabaId} onChange={set('wabaId')} /></Field>
            <Field label="Access token *" full hint={d.hasToken ? 'Saved. Leave empty to keep it.' : ''}><input className="input mono" type="password" autoComplete="new-password" value={f.accessToken} onChange={set('accessToken')} required={!d.hasToken && !(d.connected && !f.phoneNumberId)} placeholder={d.hasToken ? '••••••••' : ''} /></Field>
            <Field label="Message template" hint="Empty = plain text, which only reaches people who messaged you in the last 24 hours.">
              <input className="input mono" value={f.template} onChange={set('template')} placeholder={d.erpTemplate} />
            </Field>
            <div className="row" style={{ gap: 10 }}>
              <Field label="Language"><input className="input mono" value={f.templateLang} onChange={set('templateLang')} style={{ width: 90 }} /></Field>
              <Field label="Variables" hint="1 = the message · 2 = institute, message">
                <select className="select" value={f.templateVars} onChange={(e) => setForm({ ...f, templateVars: Number(e.target.value) })}><option value={0}>0</option><option value={1}>1</option><option value={2}>2</option></select>
              </Field>
            </div>
            <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={f.autoSend} onChange={set('autoSend')} /> Send automatically: messages the daily rules queue go out on WhatsApp without anyone pressing Send</label>
          </form>

          {check?.ok && (
            <div className="alert alert-success mt">
              WhatsApp works: <strong>{check.name}</strong> ({check.number}){check.quality && check.quality !== 'UNKNOWN' ? ` · quality ${check.quality}` : ''}
              {check.note && <div className="small" style={{ marginTop: 4 }}>{check.note}</div>}
            </div>
          )}

          {d.connected && (
            <div className="stack mt" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm" onClick={async () => setCheck(await run(() => api.post('/whatsapp/test')))} disabled={busy}>Test connection</button>
                <button type="button" className="btn btn-sm" onClick={loadTemplates} disabled={busy}>Show templates</button>
                {templates && !erp && <button type="button" className="btn btn-sm btn-primary" onClick={createTemplate} disabled={busy}>Create ERP template</button>}
                {d.hasToken && <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={disconnect} disabled={busy}>Disconnect</button>}
              </div>
              {templates && (
                <div className="table-wrap card">
                  <table className="table">
                    <thead><tr><th>Template</th><th>Status</th><th>Text</th><th /></tr></thead>
                    <tbody>{templates.map((t) => (
                      <tr key={`${t.name}-${t.language}`}>
                        <td className="nowrap mono small">{t.name}<div className="cell-sub">{t.language} · {t.category?.toLowerCase()} · {t.vars} var</div></td>
                        <td><Badge tone={t.status === 'APPROVED' ? 'good' : t.status === 'REJECTED' ? 'bad' : 'warn'}>{t.status.toLowerCase()}</Badge></td>
                        <td className="small text-2" style={{ maxWidth: 340, whiteSpace: 'pre-wrap' }}>{t.body}</td>
                        <td>{t.usable ? <button type="button" className="btn btn-sm" onClick={() => pick(t)}>{f.template === t.name ? '✓ Chosen' : 'Use'}</button> : <span className="small muted">{t.status === 'APPROVED' ? 'needs media' : ''}</span>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              <div className="row" style={{ gap: 8 }}>
                <input className="input" style={{ maxWidth: 220 }} value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="Mobile number" inputMode="tel" />
                <button type="button" className="btn btn-sm" onClick={sendTest} disabled={busy || !testPhone}><Send size={13} /> Send test message</button>
                <span className="small muted">Uses the saved template.</span>
              </div>
              <details className="small text-2">
                <summary>Register number (if sending fails with code 133010)</summary>
                <p style={{ marginTop: 6 }}>A number must be registered once for the Cloud API. Choose a 6-digit PIN: it becomes the number’s two-step verification PIN, so note it down.</p>
                <div className="row" style={{ gap: 8 }}>
                  <input className="input mono" style={{ maxWidth: 140 }} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit PIN" inputMode="numeric" />
                  <button type="button" className="btn btn-sm" onClick={register} disabled={busy || pin.length !== 6}>Register number</button>
                </div>
              </details>
              <details className="small text-2">
                <summary>Delivery receipts (optional)</summary>
                <p style={{ marginTop: 6 }}>In the Meta app: <strong>WhatsApp → Configuration → Webhook</strong>, callback URL <code>{d.webhookUrl}</code>, verify token <code>{d.verifyToken || 'shown after the first save'}</code>, subscribe to <strong>messages</strong>. The Outbox then shows Delivered / Read. Paste the app secret (App settings → Basic) to check Meta’s signature:</p>
                <input className="input mono" type="password" autoComplete="new-password" style={{ maxWidth: 320 }} value={f.appSecret} onChange={set('appSecret')} placeholder={d.hasAppSecret ? 'Saved ••••••' : 'App secret'} />
              </details>
            </div>
          )}
        </>
      )}</Async>
    </Modal>
  )
}

const DELIVERY = { accepted: ['', 'Accepted'], sent: ['', 'Sent ✓'], delivered: ['info', 'Delivered ✓✓'], read: ['good', 'Read ✓✓'] }

function OutboxList({ version, wa }) {
  const [status, setStatus] = useState('pending')
  const [rule, setRule] = useState('')
  const [channel, setChannel] = useState('')
  const state = useApi(`/outbox${qs({ status, rule, channel, v: version })}`)
  const [selected, setSelected] = useState(new Set())
  const [run, busy] = useAction()

  const mark = async (ids, newStatus) => {
    if (await run(() => api.post('/outbox/bulk', { ids, status: newStatus }), `${ids.length} marked ${newStatus}.`)) { setSelected(new Set()); state.reload() }
  }
  const sendOne = (m) => {
    if (m.phone) window.open(waLink(m.phone, m.message), '_blank', 'noopener')
    api.put(`/outbox/${m._id}`, { status: 'sent' }).then(state.reload)
  }
  // Through the WhatsApp Business API: goes out straight away, nothing to press in WhatsApp.
  const sendApi = async (ids) => {
    const r = await run(() => api.post('/outbox/send-api', { ids }))
    if (!r) return
    setResult(r)
    setSelected(new Set())
    state.reload()
  }
  const [result, setResult] = useState(null)
  const waIds = (items) => items.filter((m) => selected.has(m._id) && m.channel === 'whatsapp' && (m.status === 'pending' || m.status === 'failed')).map((m) => m._id)

  return (
    <>
      <div className="filters">
        <Segmented value={status} onChange={setStatus} options={[{ value: 'pending', label: `Pending${state.data?.counts?.pending ? ` (${state.data.counts.pending})` : ''}` }, { value: 'sent', label: 'Sent' }, { value: 'failed', label: `Failed${state.data?.counts?.failed ? ` (${state.data.counts.failed})` : ''}` }, { value: 'skipped', label: 'Skipped' }, { value: '', label: 'All' }]} />
        <select className="select" value={rule} onChange={(e) => setRule(e.target.value)}><option value="">All rules</option>{Object.entries(RULE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select className="select" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">All channels</option><option value="whatsapp">WhatsApp</option><option value="app">Staff tasks</option></select>
        {selected.size > 0 && <>
          {wa?.connected && state.data && waIds(state.data.items).length > 0 && <button className="btn btn-primary" disabled={busy} onClick={() => sendApi(waIds(state.data.items))}><Send size={15} /> {busy ? 'Sending…' : `Send ${waIds(state.data.items).length} on WhatsApp`}</button>}
          <button className="btn" disabled={busy} onClick={() => mark([...selected], 'sent')}><CheckCheck size={15} /> Mark {selected.size} sent</button>
          <button className="btn" disabled={busy} onClick={() => mark([...selected], 'skipped')}><SkipForward size={15} /> Skip</button>
        </>}
      </div>
      {result && (
        <div className={`alert ${result.failed ? 'alert-error' : 'alert-success'} mb`}>
          Sent on WhatsApp: <strong>{result.sent}</strong>{result.failed > 0 && <> · failed: <strong>{result.failed}</strong> - {result.errors.join(' / ')}</>}
        </div>
      )}
      <Async state={state}>{({ items }) => (
        <div className="card">
          {items.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr>
                  <th><input type="checkbox" aria-label="Select all" checked={selected.size === items.length} onChange={(e) => setSelected(e.target.checked ? new Set(items.map((i) => i._id)) : new Set())} /></th>
                  <th>To</th><th>Message</th><th>Rule</th><th>Status</th><th />
                </tr></thead>
                <tbody>{items.map((m) => (
                  <tr key={m._id}>
                    <td><input type="checkbox" aria-label="Select" checked={selected.has(m._id)} onChange={(e) => { const s = new Set(selected); e.target.checked ? s.add(m._id) : s.delete(m._id); setSelected(s) }} /></td>
                    <td className="nowrap">{m.toName}<div className="cell-sub">{m.channel === 'app' ? <span className="row" style={{ gap: 4 }}><Bell size={11} /> staff task</span> : m.phone}</div></td>
                    <td className="small" style={{ maxWidth: 520 }}>{m.message}</td>
                    <td><Badge>{RULE_LABEL[m.ruleKey] || m.ruleKey}</Badge><div className="cell-sub">{fmtDateTime(m.createdAt)}</div></td>
                    <td>
                      <StatusBadge value={m.status} />
                      {m.status === 'sent' && m.via === 'api' && DELIVERY[m.delivery] && <div className="cell-sub"><Badge tone={DELIVERY[m.delivery][0]}>{DELIVERY[m.delivery][1]}</Badge></div>}
                      {m.status === 'failed' && m.error && <div className="cell-sub" style={{ color: 'var(--bad)', maxWidth: 260, whiteSpace: 'normal' }}>{m.error}</div>}
                    </td>
                    <td className="nowrap">
                      {(m.status === 'pending' || m.status === 'failed') && (m.channel === 'whatsapp'
                        ? <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                            {wa?.connected && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => sendApi([m._id])} title="Send now through the WhatsApp Business API"><Send size={13} /> {m.status === 'failed' ? 'Retry' : 'Send'}</button>}
                            <button className={`btn btn-sm ${wa?.connected ? 'btn-ghost' : 'btn-primary'}`} onClick={() => sendOne(m)} title="Open in WhatsApp with the text filled in"><WhatsAppIcon size={13} color="currentColor" />{wa?.connected ? '' : ' Send'}</button>
                          </div>
                        : <button className="btn btn-sm" onClick={() => mark([m._id], 'sent')}>Done</button>)}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <Empty text="Outbox is empty." />}
        </div>
      )}</Async>
    </>
  )
}

function Logs({ version }) {
  const state = useApi(`/automation/logs?v=${version}`)
  return (
    <Async state={state}>{(logs) => (
      <div className="card">
        {logs.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>When</th><th>Rule</th><th>Trigger</th><th className="num">Queued</th><th>Result</th></tr></thead>
              <tbody>{logs.map((l) => (
                <tr key={l._id}><td className="nowrap">{fmtDateTime(l.createdAt)}</td><td>{l.ruleName}</td><td><Badge tone={l.trigger === 'schedule' ? 'info' : undefined}>{l.trigger}</Badge></td><td className="num">{l.queued}</td><td className="small text-2">{l.summary}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <Empty text="No runs yet." />}
      </div>
    )}</Async>
  )
}

export default function Automation() {
  const [tab, setTab] = useState('rules')
  const [version, setVersion] = useState(0)
  const [setup, setSetup] = useState(false)
  const { user } = useAuth()
  const wa = useApi('/whatsapp')
  const admin = user.role === 'superadmin'
  const d = wa.data
  return (
    <>
      <PageHead title="Automation" subtitle="Smart daily rules that prepare WhatsApp messages for parents and leads, and tasks for staff.">
        {admin && <button className="btn" onClick={() => setSetup(true)}><Plug size={15} /> WhatsApp API{d?.connected ? ' ✓' : ''}</button>}
      </PageHead>
      <div className={`alert ${d?.connected ? 'alert-success' : ''} mb`}>
        {d?.connected
          ? d.autoSend
            ? <>WhatsApp Business API is connected and <strong>automatic sending is on</strong>: messages the rules queue go out straight away. Failed ones stay in the Outbox under <strong>Failed</strong> to retry.</>
            : <>WhatsApp Business API is connected. In the Outbox, <strong>Send</strong> delivers a message straight away (select several to send them together). Turn on automatic sending under <strong>WhatsApp API</strong> to skip this step.</>
          : <>Messages open in WhatsApp (web or app) with the text pre-filled — click <strong>Send</strong>, then press send in WhatsApp.{admin ? <> To send automatically, connect the <strong>WhatsApp API</strong> (button above).</> : ''}</>}
      </div>
      {setup && <WhatsAppSetup onClose={() => { setSetup(false); wa.reload() }} />}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'rules', label: 'Rules' }, { value: 'outbox', label: 'Outbox' }, { value: 'logs', label: 'Run history' }]} />
      {tab === 'rules' && <Rules onRan={() => setVersion((v) => v + 1)} />}
      {tab === 'outbox' && <OutboxList version={version} wa={d} />}
      {tab === 'logs' && <Logs version={version} />}
    </>
  )
}
