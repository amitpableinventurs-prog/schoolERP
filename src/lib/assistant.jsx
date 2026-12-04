/* eslint-disable react-refresh/only-export-components */
// One AI-assistant conversation for the whole staff app: the chat popup and the
// AI Assistant page show the same chat, and it carries on while you move between pages.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from './api.js'

const STORAGE_KEY = 'assistant-chat'
const AssistantContext = createContext(null)

// The parts of an API answer worth showing (and telling the AI) after a change.
function shortResult(data) {
  if (data == null) return 'OK'
  if (typeof data !== 'object') return String(data).slice(0, 300)
  if (Array.isArray(data)) return `${data.length} record(s)`
  const keys = ['_id', 'name', 'title', 'admissionNo', 'receiptNo', 'voucherNo', 'serial', 'status', 'amount', 'date', 'ok', 'created', 'updated', 'saved', 'deleted', 'message']
  const picked = Object.fromEntries(keys.filter((k) => data[k] !== undefined && typeof data[k] !== 'object').map((k) => [k, data[k]]))
  return JSON.stringify(Object.keys(picked).length ? picked : data).slice(0, 400)
}

// The same, for people: "Saved: PTM (Parent Teacher Meeting) · receipt R-102".
function friendlyResult(data) {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return 'Saved.'
  const name = data.name || data.title || data.student?.name || data.lead?.name
  const code = data.admissionNo || data.receiptNo || data.voucherNo || data.serial
  const parts = [name, code && `no. ${code}`].filter(Boolean)
  if (parts.length) return `Saved: ${parts.join(' · ')}`
  for (const key of ['created', 'updated', 'saved', 'deleted', 'paid']) if (typeof data[key] === 'number') return `Done: ${data[key]} ${key}`
  return data.ok ? 'Done.' : 'Saved.'
}

// What happened to each proposal, as text the AI reads in the next turn.
function actionNote(a) {
  const what = `${a.summary} (${a.method} ${a.path})`
  if (a.state === 'done') return `[Action confirmed and done: ${what} → ${a.result}]`
  if (a.state === 'error') return `[Action confirmed but failed: ${what} → ${a.result}]`
  if (a.state === 'cancelled') return `[Action cancelled by the user: ${what}]`
  return `[Proposed change still waiting for confirmation: ${what}]`
}

const forModel = (messages) => messages
  .filter((m) => !m.error)
  .map((m) => ({ role: m.role, content: m.actions?.length ? `${m.content}\n\n${m.actions.map(actionNote).join('\n')}` : m.content }))

function loadChat() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || []
    // A change that was running when the page closed: its outcome is unknown.
    return saved.map((m) => (m.actions ? { ...m, actions: m.actions.map((a) => (a.state === 'running' ? { ...a, state: 'error', result: 'Page was closed while saving - check the screen to see if it was saved.' } : a)) } : m))
  } catch {
    return []
  }
}

// Reads the streamed answer: one JSON event per line.
async function readEvents(res, onEvent) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const emit = (line) => {
    if (!line.trim()) return
    try {
      onEvent(JSON.parse(line))
    } catch {
      // A broken line is skipped; the final "done" event carries the whole answer.
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      emit(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
    }
  }
  emit(buffer)
}

export function AssistantProvider({ children }) {
  const [messages, setMessages] = useState(loadChat)
  const [busy, setBusy] = useState(false)
  // While the AI works: { steps: [...], status, draft } (draft = answer text so far).
  const [live, setLive] = useState(null)
  const abortRef = useRef(null)
  const messagesRef = useRef(messages)
  const location = useLocation()
  const pageRef = useRef(location)
  useEffect(() => {
    pageRef.current = location
  }, [location])

  useEffect(() => {
    messagesRef.current = messages
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages)) } catch { /* ignore */ }
  }, [messages])

  const send = useCallback(async (text) => {
    const content = String(text || '').trim()
    if (!content || abortRef.current) return
    const next = [...messagesRef.current, { role: 'user', content }]
    messagesRef.current = next
    setMessages(next)
    setBusy(true)
    setLive({ steps: [], status: '', draft: '' })
    const steps = []
    const controller = new AbortController()
    abortRef.current = controller
    const add = (message) => setMessages((list) => [...list, message])
    try {
      const page = pageRef.current
      let res
      try {
        res = await fetch('/api/ai/chat/stream', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: forModel(next), page: { path: page.pathname + page.search, title: document.title } }),
          signal: controller.signal,
        })
      } catch (error) {
        if (error.name === 'AbortError') throw error
        throw new Error('Cannot reach the server. Check your connection and that the API is running.', { cause: error })
      }
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        if (res.status === 401) window.dispatchEvent(new Event('session-expired'))
        throw new Error(data?.error || (res.status >= 500 ? 'Server is not responding. Is the API running?' : `Request failed (${res.status})`))
      }
      let result = null
      if (!(res.headers.get('content-type') || '').includes('ndjson')) {
        result = { type: 'done', ...(await res.json()) }
      } else {
        await readEvents(res, (event) => {
          if (event.type === 'step') {
            steps.push(event.text)
            setLive((l) => ({ ...l, steps: [...steps], status: '', draft: '' }))
          } else if (event.type === 'status') {
            setLive((l) => ({ ...l, status: event.text }))
          } else if (event.type === 'reset') {
            setLive((l) => ({ ...l, draft: '' }))
          } else if (event.type === 'token') {
            setLive((l) => ({ ...l, status: '', draft: l.draft + event.text }))
          } else if (event.type === 'done' || event.type === 'error') {
            result = event
          }
        })
      }
      if (!result) throw new Error('The answer was cut off. Please try again.')
      if (result.type === 'error') throw new Error(result.error)
      add({ role: 'assistant', content: result.reply, steps, actions: (result.actions || []).map((a) => ({ ...a, state: 'pending' })) })
    } catch (error) {
      add(error.name === 'AbortError'
        ? { role: 'assistant', content: '⏹️ Stopped.', steps, error: true }
        : { role: 'assistant', content: `⚠️ ${error.message}`, steps, error: true })
    } finally {
      abortRef.current = null
      setBusy(false)
      setLive(null)
    }
  }, [])

  const stop = useCallback(() => abortRef.current?.abort(), [])

  const reset = useCallback(() => {
    abortRef.current?.abort()
    setMessages([])
  }, [])

  const setAction = useCallback((id, patch) => setMessages((list) => list.map((m) => (m.actions?.some((a) => a.id === id) ? { ...m, actions: m.actions.map((a) => (a.id === id ? { ...a, ...patch } : a)) } : m))), [])

  // The change is made by this browser with the user's own login, like any button in the app.
  const confirm = useCallback(async (action) => {
    setAction(action.id, { state: 'running' })
    try {
      const data = action.method === 'DELETE' ? await api.del(action.path)
        : action.method === 'PUT' ? await api.put(action.path, action.body || {})
          : await api.post(action.path, action.body || {})
      setAction(action.id, { state: 'done', result: shortResult(data), shown: friendlyResult(data) })
    } catch (error) {
      setAction(action.id, { state: 'error', result: error.message })
    }
  }, [setAction])

  const cancel = useCallback((action) => setAction(action.id, { state: 'cancelled' }), [setAction])

  const value = { messages, busy, live, send, stop, reset, confirm, cancel }
  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>
}

export const useAssistant = () => useContext(AssistantContext)
