// The AI assistant chat (popup and full page share the conversation, see lib/assistant.jsx).
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bot, Check, CircleCheck, ListChecks, Maximize2, Send, Square, Trash2, X } from 'lucide-react'
import Markdown from './Markdown.jsx'
import { AiNotice, Badge, useAiStatus } from './ui.jsx'
import { useAssistant } from '../lib/assistant.jsx'

const SUGGESTIONS = [
  'Aaj ki attendance ka summary do, kaunse batch me sabse kam hai?',
  'Which students have fees overdue by more than 30 days?',
  'JEE batch ke at-risk students aur unke reasons batao',
  'Which admission enquiries need a follow-up today?',
  'Library ki kaunsi books overdue hain?',
  'Post a notice for everyone: the school is closed on Monday for Diwali',
]
const POPUP_SUGGESTIONS = [
  'Is page par jo dikh raha hai uska summary do',
  'Which students have fees overdue by more than 30 days?',
  'Which admission enquiries need a follow-up today?',
]
const VERB = { POST: 'Create / run', PUT: 'Update', DELETE: 'Delete' }

function ActionCard({ action, onConfirm, onCancel }) {
  const { method, path, body, summary, state, result, shown } = action
  const danger = method === 'DELETE'
  const cls = state === 'done' ? 'is-done' : state === 'cancelled' || state === 'error' ? 'is-off' : danger ? 'is-danger' : ''
  return (
    <div className={`ai-action ${cls}`}>
      <div className="row">
        <Badge tone={danger ? 'bad' : 'ai'}>{VERB[method] || method}</Badge>
        <strong style={{ flex: 1, minWidth: 160 }}>{summary}</strong>
      </div>
      <code>{method} /api{path}</code>
      {body && Object.keys(body).length > 0 && (
        <details>
          <summary>Details</summary>
          <pre>{JSON.stringify(body, null, 2)}</pre>
        </details>
      )}
      {state === 'pending' && (
        <div className="row">
          <button className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-ai'}`} onClick={onConfirm}><Check size={14} /> Confirm</button>
          <button className="btn btn-sm" onClick={onCancel}><X size={14} /> Cancel</button>
        </div>
      )}
      {state === 'running' && <div className="row ai-action-result"><span className="spinner" /> Saving…</div>}
      {state === 'done' && <div className="ai-action-result"><Badge tone="good"><Check size={12} /> Done</Badge> {shown || 'Saved.'}</div>}
      {state === 'error' && <div className="ai-action-result"><Badge tone="bad">Failed</Badge> {result}</div>}
      {state === 'cancelled' && <div className="ai-action-result"><Badge>Cancelled</Badge></div>}
    </div>
  )
}

// What the AI did for an answer, folded away.
function StepsUsed({ steps }) {
  if (!steps?.length) return null
  return (
    <details className="ai-steps-done">
      <summary><ListChecks size={13} /> {steps.length} step{steps.length > 1 ? 's' : ''} in the ERP</summary>
      <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    </details>
  )
}

// The AI at work: each step as it happens, then the answer as it is written.
function LiveProgress({ live }) {
  return (
    <div className="msg msg-ai ai-live">
      {live.steps.length > 0 && (
        <ul className="ai-steps">
          {live.steps.map((s, i) => {
            const current = i === live.steps.length - 1 && !live.draft
            return (
              <li key={i} className={current ? 'is-current' : ''}>
                {current ? <span className="spinner" /> : <CircleCheck size={14} />} {s}
              </li>
            )
          })}
        </ul>
      )}
      {live.status && <div className="ai-status">{live.status}</div>}
      {live.draft
        ? <div className="ai-draft"><Markdown text={live.draft} /><span className="ai-caret" /></div>
        : !live.steps.length && <div className="row text-2"><span className="spinner" /> Thinking…</div>}
    </div>
  )
}

export default function AssistantChat({ compact = false }) {
  const aiEnabled = useAiStatus()
  const { messages, busy, live, send, stop, confirm, cancel } = useAssistant()
  const [input, setInput] = useState('')
  const logRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, live])

  useEffect(() => {
    if (compact) inputRef.current?.focus()
  }, [compact])

  const submit = (text) => {
    const content = (text ?? input).trim()
    if (!content || busy) return
    setInput('')
    send(content)
  }

  const last = messages.at(-1)
  const settled = !busy && last?.actions?.length > 0 && last.actions.every((a) => a.state !== 'pending' && a.state !== 'running')

  return (
    <div className={`chat ${compact ? 'chat-compact' : 'card mt'}`}>
      {compact && aiEnabled === false && <div className="chat-note"><AiNotice enabled={false} /></div>}
      <div className="chat-log" ref={logRef}>
        {messages.length === 0 && !busy && (
          <div className="stack" style={{ margin: 'auto', maxWidth: 640, textAlign: 'center', alignItems: 'center' }}>
            <div className="stat-icon" style={{ width: 48, height: 48, background: 'var(--violet-soft)', color: 'var(--violet-text)' }}><Bot size={26} /></div>
            <h2 style={compact ? { fontSize: 17 } : undefined}>How can I help today?</h2>
            <p className="text-2" style={compact ? { fontSize: 13 } : undefined}>
              I work through the ERP itself, with your login{compact ? ', and I know which page you are on' : ': students, fees, attendance, exams, LMS, library, transport, payroll, finance and more'}. Changes are saved only when you press Confirm.
            </p>
            <div className="suggestions" style={{ justifyContent: 'center' }}>
              {(compact ? POPUP_SUGGESTIONS : SUGGESTIONS).map((s) => <button key={s} onClick={() => submit(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role === 'user' ? 'msg-user' : 'msg-ai'}`}>
            {m.role === 'user' ? m.content : <Markdown text={m.content} />}
            {m.role === 'assistant' && <StepsUsed steps={m.steps} />}
            {m.actions?.length > 0 && (
              <div className="ai-actions">
                {m.actions.map((a) => <ActionCard key={a.id} action={a} onConfirm={() => confirm(a)} onCancel={() => cancel(a)} />)}
              </div>
            )}
          </div>
        ))}
        {settled && (
          <div className="suggestions">
            <button onClick={() => submit('Done. Continue with the next step, if any — otherwise give a one-line summary.')}>Continue →</button>
          </div>
        )}
        {busy && live && <LiveProgress live={live} />}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <textarea
          ref={inputRef}
          className="textarea"
          value={input}
          placeholder={compact ? 'Ask or tell me what to do…' : 'Ask or tell me what to do… (Enter to send, Shift+Enter for new line)'}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }}
        />
        {busy
          ? <button type="button" className="btn" onClick={stop} aria-label="Stop" title="Stop"><Square size={14} /></button>
          : <button className="btn btn-ai" disabled={!input.trim() || aiEnabled === false} aria-label="Send"><Send size={16} /></button>}
      </form>
    </div>
  )
}

// The chat as a panel over any page (opened from the robot button).
export function AssistantPopup({ onClose }) {
  const { messages, reset } = useAssistant()
  // Escape closes it wherever the focus is (e.g. after a Confirm button went away).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="ai-popup" role="dialog" aria-label="AI assistant">
      <div className="ai-popup-head">
        <div className="row" style={{ gap: 8, flex: 1 }}>
          <span className="ai-popup-icon"><Bot size={17} /></span>
          <strong>AI Assistant</strong>
        </div>
        {messages.length > 0 && <button className="btn btn-ghost btn-icon btn-sm" onClick={reset} title="New chat" aria-label="New chat"><Trash2 size={15} /></button>}
        <Link className="btn btn-ghost btn-icon btn-sm" to="/assistant" onClick={onClose} title="Open full page" aria-label="Open full page"><Maximize2 size={15} /></Link>
        <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
      </div>
      <AssistantChat compact />
    </div>
  )
}
