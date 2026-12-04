// The AI assistant works only through the ERP's own REST API, as the logged-in user:
// - reads (GET) run in this process through the Express app with the user's session
//   cookie, so login, role, wing and module checks apply exactly as in the browser;
// - changes (POST/PUT/DELETE) are never run by the AI. They go back to the screen as
//   proposals, and the user's browser makes the call only after they press Confirm.
// No database access here.
import crypto from 'node:crypto'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { z } from 'zod'
import { describeEndpoint, findEndpoints, isBlocked, matchEndpoint } from './api-catalog.js'

let app = null
export const setAgentApp = (expressApp) => {
  app = expressApp
}

const TIMEOUT_MS = 30_000

// One request through the Express app, without a network hop (works behind
// LiteSpeed/Hostinger, where the app has no port of its own to call).
function dispatch({ method, url, headers }) {
  if (!app) return Promise.reject(new Error('The ERP API is not ready yet.'))
  return new Promise((resolve, reject) => {
    const socket = new Socket()
    Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' })
    const req = new IncomingMessage(socket)
    Object.assign(req, { method, url, headers, httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1 })
    req.push(null)
    const res = new ServerResponse(req)
    const chunks = []
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      reject(new Error('The ERP took too long to answer.'))
    }, TIMEOUT_MS)
    const keep = (chunk, encoding) => {
      if (chunk == null || done) return
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'))
    }
    res.write = (chunk, encoding, cb) => {
      keep(chunk, encoding)
      ;(typeof encoding === 'function' ? encoding : cb)?.()
      return true
    }
    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') [cb, chunk] = [chunk, null]
      if (typeof encoding === 'function') [cb, encoding] = [encoding, undefined]
      keep(chunk, encoding)
      if (!done) {
        done = true
        clearTimeout(timer)
        res.finished = true
        resolve({ status: res.statusCode, type: String(res.getHeader('content-type') || ''), body: Buffer.concat(chunks) })
        res.emit('finish')
      }
      cb?.()
      return res
    }
    Object.defineProperty(res, 'headersSent', { get: () => done || Boolean(res._header) })
    try {
      app(req, res)
    } catch (error) {
      clearTimeout(timer)
      done = true
      reject(error)
    }
  })
}

// The user's own session and address, so the API sees the same person and institute.
export function forwardHeaders(req) {
  return {
    host: req.get('host') || 'localhost',
    cookie: req.get('cookie') || '',
    accept: 'application/json',
    'user-agent': 'ERP AI assistant',
    'x-forwarded-for': req.ip || '',
    'x-forwarded-proto': req.protocol,
  }
}

/* ── Keeping answers small enough for the model ── */

const DROP = new Set(['__v', 'password', 'passwordHash', 'hash', 'salt', 'token', 'secret', 'descriptor', 'descriptors', 'faceDescriptors', 'publicKey', 'credentialId', 'credentials', 'trackingToken', 'kioskToken', 'signatureB64'])
// Long lists are sent "slim" (linked records cut down to their name and id, no
// timestamps) so one call can return all rows instead of the model paging batch by batch.
const FULL_ITEMS = 40
const SLIM_ITEMS = 300
const MAX_CHARS = 45_000
const LABELS = ['_id', 'name', 'title', 'admissionNo', 'receiptNo', 'voucherNo', 'loginId', 'type', 'status']
const SLIM_DROP = new Set(['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt', 'photo', 'address', 'notes', 'description', 'instructions'])

function prune(value, depth = 0, slim = false) {
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return '[file data]'
    const max = slim ? 120 : 600
    return value.length > max ? `${value.slice(0, max)}…` : value
  }
  if (!value || typeof value !== 'object') return value
  if (depth > 6) return '…'
  if (Array.isArray(value)) {
    if (value.length > FULL_ITEMS && value.every((v) => typeof v === 'number')) return `[${value.length} numbers]`
    const thin = slim || value.length > FULL_ITEMS
    const limit = thin ? SLIM_ITEMS : FULL_ITEMS
    const out = value.slice(0, limit).map((v) => prune(v, depth + 1, thin))
    if (value.length > limit) out.push(`… ${value.length - limit} more not shown (narrow it with query filters such as ?q=, ?batch=, ?status=)`)
    return out
  }
  // In a slim list, a linked record (student, batch…) inside a row is just its label.
  if (slim && depth >= 2) {
    const label = Object.fromEntries(LABELS.filter((k) => value[k] !== undefined && typeof value[k] !== 'object').map((k) => [k, value[k]]))
    if (Object.keys(label).length) return label
  }
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (DROP.has(k) || /Hash$/.test(k) || (slim && SLIM_DROP.has(k))) continue
    out[k] = prune(v, depth + 1, slim)
  }
  return out
}

function formatResponse({ status, type, body }) {
  const text = body.toString('utf8')
  if (type.includes('application/json')) {
    let data
    try {
      data = JSON.parse(text)
    } catch {
      return `HTTP ${status}: unreadable answer.`
    }
    if (status >= 400) return `Error ${status}: ${data?.error || 'request failed'}`
    const head = Array.isArray(data) ? `${data.length} record(s)${data.length > FULL_ITEMS ? ' (compact view; open one record for every detail)' : ''}.\n` : ''
    const json = JSON.stringify(prune(data))
    return head + (json.length > MAX_CHARS ? `${json.slice(0, MAX_CHARS)}… (cut here; ask for less with filters)` : json)
  }
  if (status >= 400) return `Error ${status}.`
  if (type.startsWith('text/')) return text.length > 6000 ? `${text.slice(0, 6000)}… (cut)` : text
  return `This endpoint returns a file (${type || 'binary'}, ${body.length} bytes); it can only be opened in the app.`
}

/* ── Exact numbers: counting and adding up is done here, not by the model ── */

const at = (row, dotPath) => dotPath.split('.').reduce((v, key) => (v == null ? v : v[key]), row)

// A group key readable by people: a linked record becomes "Name (admission no.)".
function keyOf(value) {
  if (value == null || value === '') return '(none)'
  if (typeof value !== 'object') return String(value)
  const name = value.name || value.title || value.label || value.loginId || value._id
  const code = value.admissionNo || value.receiptNo || value.voucherNo || value.serial
  return code ? `${name} (${code})` : String(name)
}

const round2 = (n) => Math.round(n * 100) / 100

export function totals(rows, { groupBy, sums = [], top = 50 }) {
  const add = (target, row) => {
    target.rows += 1
    for (const field of sums) target[field] = round2((target[field] || 0) + (Number(at(row, field)) || 0))
  }
  const overall = { rows: 0 }
  const groups = new Map()
  for (const row of rows) {
    add(overall, row)
    if (!groupBy) continue
    const key = keyOf(at(row, groupBy))
    if (!groups.has(key)) groups.set(key, { [groupBy]: key, rows: 0 })
    add(groups.get(key), row)
  }
  const result = { overall }
  if (groupBy) {
    const by = sums[0] || 'rows'
    const list = [...groups.values()].sort((a, b) => b[by] - a[by])
    result.groups = list.slice(0, Math.max(1, Math.min(top, 300)))
    result.groupCount = list.length
    if (list.length > result.groups.length) result.note = `${list.length - result.groups.length} smaller groups not shown`
  }
  return result
}

// "/api/students?q=ravi" → { pathname: "/students", search: "?q=ravi" }
function splitPath(raw) {
  const value = String(raw || '').trim()
  if (!value.startsWith('/') || value.includes('..') || /[\s#]/.test(value)) return null
  const url = new URL(value, 'http://erp.local')
  const pathname = url.pathname.replace(/^\/api(?=\/)/, '').replace(/\/+$/, '') || '/'
  return { pathname, search: url.search }
}

/* ── Tools ({ name, label, description, inputSchema, run }; label = live step text) ── */

const MAX_PROPOSALS = 5

// "/fees/installments?status=overdue" → "fees › installments (status overdue)" for the live steps.
function readablePath(raw) {
  const parts = splitPath(raw)
  if (!parts) return String(raw || '')
  const words = parts.pathname.split('/').filter((seg) => seg && !/^[a-f0-9]{24}$/i.test(seg)).map((seg) => seg.replace(/-/g, ' '))
  const query = [...new URLSearchParams(parts.search)].map(([k, v]) => `${k} ${v}`).join(', ')
  return `${words.join(' › ') || 'home'}${query ? ` (${query})` : ''}`
}

export function makeApiTools({ user, headers }) {
  const proposals = []

  const resolve = (method, rawPath) => {
    const parts = splitPath(rawPath)
    if (!parts) return { error: 'Give the path starting with "/", e.g. /students?q=ravi.' }
    if (isBlocked(method, parts.pathname)) return { error: `${method} ${parts.pathname} is not available to the assistant. Tell the user to do this on its screen.` }
    const endpoint = matchEndpoint(user, method, parts.pathname)
    if (!endpoint) return { error: `There is no ${method} ${parts.pathname} endpoint this user may call. Use find_endpoints to look it up.` }
    return { ...parts, endpoint }
  }

  const tools = [
    {
      name: 'find_endpoints',
      label: ({ area, keyword }) => `Looking up what the ERP can do${area ? ` in ${area}` : ''}${keyword ? ` for "${keyword}"` : ''}`,
      description: 'Look up the ERP API endpoints this user may call: method, path, query parameters, body fields, which roles may use it and a note. Filter by area (first path segment, e.g. "fees", "students", "transport") and/or keywords. Use it before calling an endpoint you have not seen yet.',
      inputSchema: z.object({
        area: z.string().optional().describe('First path segment, e.g. "fees"'),
        keyword: z.string().optional().describe('Words to match in path, note or field names, e.g. "overdue installments"'),
      }),
      run: async ({ area, keyword }) => {
        const list = findEndpoints(user, { area, keyword })
        if (!list.length) return 'No matching endpoint for this user. Try another area or keyword (or none to list the area).'
        const lines = list.slice(0, 80).map(describeEndpoint)
        return `${list.length} endpoint(s). ":id" parts are record ids (_id) from list answers. Roles in [ ] (admins may use all).\n${lines.join('\n')}${list.length > 80 ? '\n… more: narrow the search.' : ''}`
      },
    },
    {
      name: 'api_get',
      label: ({ path }) => `Reading ${readablePath(path)}`,
      description: 'Read live data by calling a GET endpoint of the ERP API as the user, e.g. /fees/installments?status=overdue or /students/<id>. Returns the JSON answer (long lists are shortened).',
      inputSchema: z.object({
        path: z.string().describe('Path with query string, starting with "/", without "/api"'),
      }),
      run: async ({ path }) => {
        const target = resolve('GET', path)
        if (target.error) return target.error
        const response = await dispatch({ method: 'GET', url: `/api${target.pathname}${target.search}`, headers })
        return formatResponse(response)
      },
    },
    {
      name: 'api_totals',
      label: ({ path, group_by: groupBy }) => `Adding up ${readablePath(path)}${groupBy ? ` per ${groupBy}` : ''}`,
      description: 'Exact counts, totals and rankings computed by the server from a GET list endpoint (all rows, nothing cut). Use it whenever the answer needs numbers added up, counted or ranked - never add numbers yourself. Groups rows by a field (dot path such as "student", "batch.name", "status", "mode") and sums numeric fields (e.g. "balance", "amount,paid"). Returns each group with its row count and sums, biggest first, and the overall totals.',
      inputSchema: z.object({
        path: z.string().describe('GET list path with query string, e.g. /fees/installments?status=overdue'),
        group_by: z.string().optional().describe('Field to group by (dot path). Omit for overall totals only.'),
        sum: z.string().optional().describe('Comma-separated numeric fields to add up, e.g. "balance" or "amount,paid"'),
        top: z.number().int().optional().describe('How many groups to return (default 50)'),
      }),
      run: async ({ path, group_by: groupBy, sum, top = 50 }) => {
        const target = resolve('GET', path)
        if (target.error) return target.error
        const response = await dispatch({ method: 'GET', url: `/api${target.pathname}${target.search}`, headers })
        if (response.status >= 400 || !response.type.includes('application/json')) return formatResponse(response)
        const data = JSON.parse(response.body.toString('utf8'))
        // A list, or an object holding lists ({ rows, unscheduled }): use the biggest one.
        const lists = Array.isArray(data) ? [['', data]] : Object.entries(data || {}).filter(([, v]) => Array.isArray(v))
        if (!lists.length) return 'This endpoint does not return a list. Use api_get instead.'
        const [listKey, rows] = lists.sort((a, b) => b[1].length - a[1].length)[0]
        const result = totals(rows, { groupBy, sums: String(sum || '').split(',').map((s) => s.trim()).filter(Boolean), top })
        return JSON.stringify(listKey ? { list: listKey, ...result } : result)
      },
    },
    {
      name: 'propose_change',
      label: ({ summary }) => `Preparing a change for you to confirm: ${summary || ''}`,
      description: 'Prepare a change (create, update, delete or an action such as collecting a fee, marking attendance, issuing a certificate). It is NOT carried out now: the user sees it with a Confirm button and the ERP runs it only if they confirm. Look up the endpoint and the exact ids first. One proposal per step; if a later step needs the result of this one, wait for the user to confirm.',
      inputSchema: z.object({
        method: z.enum(['POST', 'PUT', 'DELETE']),
        path: z.string().describe('Path starting with "/", without "/api", e.g. /leads/<id>/followups'),
        body_json: z.string().optional().describe('The request body as a JSON object text, using the field names from find_endpoints. Omit for DELETE.'),
        summary: z.string().describe('One plain sentence for the user saying exactly what will happen, with names and amounts'),
      }),
      run: async ({ method, path, body_json: bodyJson, summary }) => {
        if (proposals.length >= MAX_PROPOSALS) return `Only ${MAX_PROPOSALS} changes can wait for confirmation at once. Ask the user to confirm these first.`
        const target = resolve(method, path)
        if (target.error) return target.error
        let body
        if (bodyJson && method !== 'DELETE') {
          try {
            body = JSON.parse(bodyJson)
          } catch {
            return 'body_json is not valid JSON. Send a JSON object.'
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body_json must be a JSON object.'
        }
        const proposal = { id: crypto.randomUUID(), method, path: `${target.pathname}${target.search}`, body, summary: String(summary).slice(0, 300), endpoint: target.endpoint.note || '' }
        proposals.push(proposal)
        return `Waiting for the user's confirmation (not done yet): ${method} ${proposal.path}. Tell the user in one line what will happen and that they must press Confirm below. Do not say it is done.`
      },
    },
  ]

  return { tools, proposals }
}

// Small read used to set up the assistant (institute name etc.), through the API too.
export async function apiRead(headers, path) {
  try {
    const response = await dispatch({ method: 'GET', url: `/api${path}`, headers })
    if (response.status >= 400 || !response.type.includes('application/json')) return null
    return JSON.parse(response.body.toString('utf8'))
  } catch {
    return null
  }
}
