// Catalogue of the ERP's own REST endpoints, read from the route files when first
// needed, so it always matches the code. The AI assistant uses it to find which
// endpoint answers a question (it never touches the database itself).
//
// Each entry: { method, path, area, access, note, query[], body[] }
//   access: 'any' | 'super' | [roles] (admins may call every [roles] endpoint)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STAFF_ROLES } from './auth.js'

const ROUTES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes')

// Where each route file is mounted under /api (see index.js). Files left out are
// public device / file endpoints the assistant has no use for.
const FILES = {
  'core.js': '', 'academics.js': '', 'exams.js': '', 'office.js': '', 'lms.js': '', 'superadmin.js': '',
  'transport.js': '', 'payroll.js': '', 'finance.js': '', 'certificates.js': '', 'campus.js': '',
  'library.js': '', 'biometric.js': '', 'gps.js': '', 'portal.js': '/portal', 'parent.js': '/parent',
}
// Routers inside those files that are not staff API (public GPS pings).
const SKIP_ROUTERS = new Set(['gpsPublic'])
// Access implied by the router of the portal / parent files.
const FILE_ACCESS = { 'portal.js': ['student'], 'parent.js': ['parent'] }

// Never offered to the assistant: login/session, passwords and generated
// credentials, AI endpoints (no loops), uploads and device plumbing.
const BLOCKED = [
  /^\/ai(\/|$)/, /^\/auth(\/|$)(?!me$)/, /^\/files(\/|$)/, /^\/sync(\/|$)/, /^\/desktop(\/|$)/,
  /^\/platform(\/|$)/, /^\/verify(\/|$)/, /^\/kiosk(\/|$)/, /^\/gps(\/|$)/,
]
const BLOCKED_WRITES = [/password/i, /parent-login/, /^\/users(\/|$)/, /reset-device/, /^\/desktop-apps(\/|$)/]

export function isBlocked(method, p) {
  if (BLOCKED.some((rx) => rx.test(p))) return true
  return method !== 'GET' && BLOCKED_WRITES.some((rx) => rx.test(p))
}

const unique = (list) => [...new Set(list)].filter(Boolean)
const quoted = (text) => [...String(text || '').matchAll(/['"`]([^'"`\s]+)['"`]/g)].map((m) => m[1])

// allow('a', 'b') / staffOnly / superOnly / local aliases → access value.
function accessOf(segment, aliases) {
  const inline = segment.match(/allow\(([^)]*)\)/)
  if (inline) return quoted(inline[1])
  for (const id of segment.match(/\b\w+\b/g) || []) {
    if (id === 'superOnly') return 'super'
    if (id === 'staffOnly') return [...STAFF_ROLES]
    if (aliases[id]) return aliases[id]
  }
  return null
}

// const FIELDS = ['a', 'b', ...OTHER] lists of a route file.
function constLists(text) {
  const lists = {}
  for (const m of text.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*\[([^\]]*)\]/g)) lists[m[1]] = m[2]
  const expand = (src = '', depth = 0) => [
    ...quoted(src),
    ...(depth < 3 ? [...src.matchAll(/\.\.\.([A-Z][A-Z0-9_]*)/g)].flatMap((s) => (lists[s[1]] ? expand(lists[s[1]], depth + 1) : [])) : []),
  ]
  return { lists, expand }
}

// Field names a handler reads from req.body / req.query.
function fieldsUsed(code, source, consts) {
  const names = [...code.matchAll(new RegExp(`req\\.${source}\\.(\\w+)`, 'g'))].map((m) => m[1])
  names.push(...[...code.matchAll(new RegExp(`req\\.${source}\\[['"](\\w+)['"]\\]`, 'g'))].map((m) => m[1]))
  for (const m of code.matchAll(new RegExp(`pick\\(req\\.${source},\\s*(?:\\[([^\\]]*)\\]|([A-Z][A-Z0-9_]*))`, 'g'))) {
    names.push(...consts.expand(m[1] ?? consts.lists[m[2]] ?? ''))
  }
  for (const m of code.matchAll(new RegExp(`const\\s*\\{([^}]*)\\}\\s*=\\s*req\\.${source}\\b`, 'g'))) {
    names.push(...m[1].split(',').map((part) => part.split(/[:=]/)[0].trim().replace(/^\.\.\./, '')))
  }
  return unique(names).filter((n) => /^\w+$/.test(n))
}

function commentAbove(text, index) {
  const lines = text.slice(0, index).split('\n')
  lines.pop() // the route line itself (text before the match on that line)
  const out = []
  while (lines.length && /^\s*\/\//.test(lines.at(-1))) out.unshift(lines.pop().replace(/^\s*\/\/\s?/, ''))
  return out.join(' ').trim()
}

function parseFile(file, prefix) {
  const text = fs.readFileSync(path.join(ROUTES_DIR, file), 'utf8')
  const consts = constLists(text)
  const aliases = {}
  for (const m of text.matchAll(/const\s+(\w+)\s*=\s*allow\(([^)]*)\)/g)) aliases[m[1]] = quoted(m[2])
  // router.use(['/admin', '/activity'], superOnly) → every path under those prefixes.
  const prefixAccess = []
  for (const m of text.matchAll(/\w+\.use\(\s*(\[[^\]]*\]|'[^']+')\s*,\s*(\w+)\s*\)/g)) {
    const access = accessOf(m[2], aliases)
    if (access) for (const p of quoted(m[1])) prefixAccess.push([p, access])
  }
  const fileAccess = FILE_ACCESS[file]
  const entries = []
  const add = (method, p, access, extra) => {
    const full = `${prefix}${p === '/' ? '' : p}` || '/'
    const fromPrefix = prefixAccess.find(([pre]) => p === pre || p.startsWith(`${pre}/`))?.[1]
    entries.push({ method, path: full, access: fileAccess || access || fromPrefix || 'any', note: '', query: [], body: [], ...extra })
  }

  const routeRx = /(?:^|\n)[ \t]*(\w+)\.(get|post|put|delete|patch)\(\s*'([^']+)'\s*,/g
  const routes = [...text.matchAll(routeRx)].filter((m) => !SKIP_ROUTERS.has(m[1]))
  routes.forEach((m, i) => {
    const start = m.index + m[0].length
    const end = routes[i + 1]?.index ?? text.length
    const code = text.slice(start, end)
    const handlerAt = code.search(/asyncHandler\(|\(req\b|async\s*\(req\b/)
    const access = accessOf(handlerAt > 0 ? code.slice(0, handlerAt) : '', aliases)
    add(m[2].toUpperCase(), m[3], access, {
      note: commentAbove(text, m.index + (m[0].startsWith('\n') ? 1 : 0)).slice(0, 300),
      query: fieldsUsed(code, 'query', consts),
      body: m[2] === 'get' ? [] : fieldsUsed(code, 'body', consts),
    })
  })

  // Standard CRUD routers (crud.js): list / get / create / update / delete (+ restore).
  for (const m of text.matchAll(/\w+\.use\(\s*'([^']+)'\s*,\s*crudRouter\(\s*(\w+)\s*,\s*\{([\s\S]*?)\n\}\)\)/g)) {
    const [, base, model, opts] = m
    const list = (key) => {
      const found = opts.match(new RegExp(`\\b${key}:\\s*(?:\\[([^\\]]*)\\]|([A-Z][A-Z0-9_]*))`))
      return consts.expand(found?.[1] ?? consts.lists[found?.[2]])
    }
    const read = accessOf(opts.match(/\bread:\s*([^\n]*)/)?.[1] || '', aliases)
    const write = accessOf(opts.match(/\bwrite:\s*([^\n]*)/)?.[1] || '', aliases)
    const fields = list('fields')
    const filters = list('filters')
    const soft = /softDelete:\s*true/.test(opts)
    const note = commentAbove(text, m.index)
    add('GET', base, read, { note: `List ${model} records. ${note}`.trim(), query: unique([list('search').length ? 'q' : '', ...filters, soft ? 'archived' : '']) })
    add('GET', `${base}/:id`, read, { note: `One ${model} record.` })
    add('POST', base, write, { note: `Create a ${model}.`, body: fields })
    add('PUT', `${base}/:id`, write, { note: `Update a ${model} (send only the fields to change).`, body: fields })
    add('DELETE', `${base}/:id`, write, { note: soft ? `Archive a ${model} (can be restored).` : `Delete a ${model} permanently.` })
    if (soft) add('POST', `${base}/:id/restore`, write, { note: `Restore an archived ${model}.` })
  }
  return entries
}

let cache = null

export function apiCatalog() {
  if (cache) return cache
  const all = []
  for (const [file, prefix] of Object.entries(FILES)) {
    try {
      all.push(...parseFile(file, prefix))
    } catch (error) {
      console.warn(`[ai] Could not read routes/${file} for the assistant:`, error.message)
    }
  }
  const seen = new Set()
  cache = all
    .filter((e) => !isBlocked(e.method, e.path))
    .filter((e) => {
      const key = `${e.method} ${e.path}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map((e) => ({
      ...e,
      area: e.path.split('/')[1] === 'portal' || e.path.split('/')[1] === 'parent' ? e.path.split('/').slice(1, 3).join('/') : e.path.split('/')[1],
      rx: new RegExp(`^${e.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:\w+/g, '[^/]+')}$`),
    }))
  return cache
}

export function canCall(user, entry) {
  const admin = user.role === 'admin' || user.role === 'superadmin'
  if (entry.access === 'any') return !['student', 'parent'].includes(user.role) || /^\/(portal|parent)(\/|$)/.test(entry.path) || entry.path === '/auth/me'
  if (entry.access === 'super') return user.role === 'superadmin'
  // Portal endpoints are only for that role; admins cannot call them either.
  if (entry.access.includes('student') || entry.access.includes('parent')) return entry.access.includes(user.role)
  return admin || entry.access.includes(user.role)
}

export const catalogFor = (user) => apiCatalog().filter((e) => canCall(user, e))

// The endpoint a concrete call (/students/65ab…/fees) belongs to, if the user may call it.
export function matchEndpoint(user, method, p) {
  const candidates = catalogFor(user).filter((e) => e.method === method && e.rx.test(p))
  // Prefer fixed segments over :params (/exams/schedule before /exams/:id).
  return candidates.sort((a, b) => (a.path.match(/:/g) || []).length - (b.path.match(/:/g) || []).length)[0] || null
}

const accessLabel = (a) => (a === 'any' ? '' : a === 'super' ? ' [super admin]' : ` [${a.length ? a.join('/') : 'admin'}]`)

export function describeEndpoint(e) {
  const q = e.query.length ? ` ?${e.query.join('&')}` : ''
  const b = e.body.length ? ` body{${e.body.join(', ')}}` : ''
  return `${e.method} ${e.path}${q}${b}${accessLabel(e.access)}${e.note ? ` — ${e.note}` : ''}`
}

// Every GET endpoint this user may call, one short line each, for the system prompt:
// the model can read data at once instead of looking endpoints up first (~1k tokens).
export function readMap(user) {
  return catalogFor(user)
    .filter((e) => e.method === 'GET')
    .map((e) => `${e.path}${e.query.length ? ` ?${e.query.join('&')}` : ''}${e.note ? ` — ${e.note.slice(0, 70)}` : ''}`)
    .join('\n')
}

// "fees(12), students(9), …" for the system prompt.
export function areaSummary(user) {
  const counts = {}
  for (const e of catalogFor(user)) counts[e.area] = (counts[e.area] || 0) + 1
  return Object.entries(counts).sort().map(([a, n]) => `${a}(${n})`).join(', ')
}

export function findEndpoints(user, { area, keyword, method } = {}) {
  const words = String(keyword || '').toLowerCase().split(/\s+/).filter(Boolean)
  const list = catalogFor(user).filter((e) => {
    if (area && e.area !== area.replace(/^\/+/, '') && !e.path.startsWith(`/${area.replace(/^\/+/, '')}`)) return false
    if (method && e.method !== method.toUpperCase()) return false
    if (!words.length) return true
    const hay = `${e.path} ${e.note} ${e.query.join(' ')} ${e.body.join(' ')}`.toLowerCase()
    return words.some((w) => hay.includes(w))
  })
  return list
}
