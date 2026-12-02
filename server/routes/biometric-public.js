// Biometric endpoints that work without a login.
//
// 1) eSSL / ZKTeco attendance machines, "ADMS" / "Cloud server" push (the iclock protocol).
//    On the machine: Menu → Comm. → Cloud Server Setting → Server address = this site's
//    domain, Server port = 80 (or 443 with HTTPS on), Enable Domain Name = ON. It then calls:
//      GET  /iclock/cdata?SN=…&options=all    handshake: gets its upload settings
//      POST /iclock/cdata?SN=…&table=ATTLOG   punches: PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify …
//      POST /iclock/cdata?SN=…&table=OPERLOG  users typed in on the machine, admin actions
//      GET  /iclock/getrequest?SN=…           asks for commands (add users, re-send logs…)
//      POST /iclock/devicecmd?SN=…            command results
//    The protocol has no password, so a machine counts only after it is approved under
//    Biometric → Devices (an unknown serial number shows up there as "pending").
//
// 2) The face kiosk (/kiosk/<token> in a tablet / PC browser): the browser turns the
//    camera picture into a face descriptor and the server finds who it is.
import crypto from 'node:crypto'
import express, { Router } from 'express'
import { BiometricDevice, Setting } from '../models.js'
import { resolveTenant } from '../platform/resolve.js'
import { currentTenant } from '../tenancy.js'
import { asyncHandler, httpError } from '../util.js'
import { hasModule } from '../../shared/modules.js'
import { bioSettings, localStamp, matchFace, peopleByBioIds, recordPunch, savePunches, todayIn, tzOffsetMinutes, validDescriptor } from '../biometric.js'

export const ONLINE_MS = 3 * 60_000
export const newKioskToken = () => crypto.randomBytes(18).toString('base64url')

/* ── Server → machine commands ── */

const cleanName = (name) => String(name || '').replace(/[\t\r\n]/g, ' ').trim().slice(0, 24)

// Adds / renames a user on the machine. Only the ID and name are sent, so fingerprints,
// cards, passwords and admin rights enrolled on the machine stay as they are.
export const userCommand = (device, bioId, name) => (device.legacy
  ? `DATA USER PIN=${bioId}\tName=${cleanName(name)}`
  : `DATA UPDATE USERINFO PIN=${bioId}\tName=${cleanName(name)}`)

// Queues commands for a machine; it collects them on its next poll (every ~30 s).
export async function queueCommands(deviceId, items) {
  if (!items.length) return 0
  const device = await BiometricDevice.findById(deviceId, 'cmdSeq commands')
  if (!device) return 0
  // Same command still waiting (e.g. "send users" pressed twice): keep the old one.
  const waiting = new Set(device.commands.filter((c) => c.status === 'queued' || c.status === 'sent').map((c) => c.cmd))
  let seq = device.cmdSeq || 0
  let added = 0
  for (const item of items) {
    if (waiting.has(item.cmd)) continue
    waiting.add(item.cmd)
    device.commands.push({ id: ++seq, cmd: item.cmd, label: item.label, status: 'queued' })
    added++
  }
  // Keep the list bounded: drop the oldest finished ones.
  if (device.commands.length > 3000) {
    const keep = device.commands.filter((c) => c.status === 'queued' || c.status === 'sent')
    const done = device.commands.filter((c) => c.status === 'done' || c.status === 'failed').slice(-Math.max(0, 3000 - keep.length))
    device.commands = [...done, ...keep]
  }
  device.cmdSeq = seq
  await device.save()
  return added
}

/* ── ADMS (iclock) ── */

export const admsRoutes = Router()
admsRoutes.use(express.text({ type: () => true, limit: '20mb' }))
admsRoutes.use(resolveTenant)
admsRoutes.use((req, res, next) => {
  if (hasModule(req.modules, 'biometric')) return next()
  res.status(403).type('text/plain').send('Biometric attendance is not enabled for this institute.')
})

const text = (res, body, status = 200) => res.status(status).type('text/plain').send(body)
const serialOf = (req) => String(req.query.SN || req.query.sn || '').trim().toUpperCase()
const VERIFY = { 0: 'password', 1: 'fingerprint', 2: 'card', 3: 'password', 4: 'card', 15: 'face', 25: 'palm' }

// Machine for this request (created as "pending" the first time an unknown one knocks).
const seenAt = new Map()
async function machine(req) {
  const serialNo = serialOf(req)
  if (!/^[A-Z0-9_-]{4,40}$/.test(serialNo)) return null
  let device = await BiometricDevice.findOne({ kind: 'essl', serialNo })
  if (!device) {
    if (await BiometricDevice.countDocuments({ status: 'pending' }) >= 20) return null
    try {
      device = await BiometricDevice.create({ name: `New machine ${serialNo}`, kind: 'essl', serialNo, status: 'pending', acceptFrom: todayIn((await bioSettings()).timeZone), lastIp: req.ip, lastSeenAt: new Date() })
    } catch (error) {
      if (error.code !== 11000) throw error
      device = await BiometricDevice.findOne({ kind: 'essl', serialNo })
    }
  }
  // "Last seen" is written at most every 30 s (machines poll often).
  const key = `${currentTenant()?.code || 'main'}:${device._id}`
  if (Date.now() - (seenAt.get(key) || 0) > 30_000) {
    seenAt.set(key, Date.now())
    if (seenAt.size > 5000) seenAt.clear()
    await BiometricDevice.updateOne({ _id: device._id }, { $set: { lastSeenAt: new Date(), lastIp: req.ip } }, { timestamps: false })
  }
  return device
}

// Handshake: the machine's upload settings. Older and newer firmware use different
// names for the same values, so both are sent (unknown lines are ignored).
admsRoutes.get('/cdata', asyncHandler(async (req, res) => {
  const device = await machine(req)
  if (!device) return text(res, 'Unknown device', 400)
  const settings = await bioSettings()
  const offset = tzOffsetMinutes(settings.timeZone)
  const stamp = device.attStamp || '0'
  const opStamp = device.opStamp || '0'
  text(res, [
    `GET OPTION FROM: ${device.serialNo}`,
    `ATTLOGStamp=${stamp}`,
    `OPERLOGStamp=${opStamp}`,
    'ATTPHOTOStamp=9999',
    `Stamp=${stamp}`,
    `OpStamp=${opStamp}`,
    'PhotoStamp=9999',
    'ErrorDelay=60',
    'Delay=30',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog OpLog EnrollUser ChgUser',
    // Whole hours as hours, otherwise minutes (India: 330).
    `TimeZone=${offset % 60 === 0 ? offset / 60 : offset}`,
    'Realtime=1',
    'Encrypt=None',
    'ServerVer=2.4.1',
    'PushProtVer=2.4.1',
  ].join('\r\n') + '\r\n')
}))

function parseAttLine(line) {
  const parts = line.includes('\t') ? line.split('\t') : line.trim().split(/\s+/)
  let [pin, stamp, status, verify] = parts
  // Space-separated firmware: PIN DATE TIME STATUS VERIFY
  if (!line.includes('\t') && /^\d{4}-\d{2}-\d{2}$/.test(stamp || '')) [pin, stamp, status, verify] = [parts[0], `${parts[1]} ${parts[2]}`, parts[3], parts[4]]
  pin = String(pin || '').trim()
  const m = String(stamp || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (!/^\w{1,24}$/.test(pin) || !m) return null
  const time = `${m[2]}:${m[3]}:${m[4] || '00'}`
  if (Number(m[2]) > 23 || Number(m[3]) > 59) return null
  return { bioId: pin.replace(/^0+(?=\d)/, ''), date: m[1], time, status: Number(status), verify: VERIFY[Number(verify)] || (verify != null && verify !== '' ? `mode ${verify}` : undefined) }
}

// "USER PIN=1001\tName=Ravi\t…" lines: names typed on the machine, shown next to IDs not
// linked to anyone yet.
function parseUsers(lines) {
  const users = {}
  for (const line of lines) {
    if (!line.startsWith('USER ')) continue
    const fields = Object.fromEntries(line.slice(5).split('\t').map((f) => {
      const at = f.indexOf('=')
      return at > 0 ? [f.slice(0, at).trim(), f.slice(at + 1).trim()] : [f, '']
    }))
    const pin = String(fields.PIN || '').replace(/^0+(?=\d)/, '')
    if (/^\w{1,24}$/.test(pin)) users[pin] = cleanName(fields.Name) || ''
  }
  return users
}

admsRoutes.post('/cdata', asyncHandler(async (req, res) => {
  const device = await machine(req)
  if (!device) return text(res, 'Unknown device', 400)
  const table = String(req.query.table || '').toUpperCase()
  const lines = (typeof req.body === 'string' ? req.body : '').split(/\r?\n/).map((l) => l.replace(/\0/g, '')).filter((l) => l.trim())
  // Not approved yet: refuse, so the machine keeps its punches and sends them again later.
  if (device.status === 'pending' && table === 'ATTLOG') return text(res, 'Device not approved yet', 403)

  if (table === 'ATTLOG') {
    if (device.status === 'disabled') return text(res, `OK: ${lines.length}`)
    const settings = await bioSettings()
    const tomorrow = localStamp(new Date(Date.now() + 86_400_000), settings.timeZone).date
    const rows = lines.map(parseAttLine).filter((r) => r && r.date <= tomorrow && (!device.acceptFrom || r.date >= device.acceptFrom))
    const people = await peopleByBioIds(rows.map((r) => r.bioId))
    // Big backlogs (a machine catching up) are saved in chunks.
    for (let i = 0; i < rows.length; i += 500) {
      await savePunches(rows.slice(i, i + 500).map((r) => ({
        person: people.get(r.bioId), bioId: r.bioId, date: r.date, time: r.time, source: 'device', device: device._id, verify: r.verify,
      })), settings)
    }
    if (req.query.Stamp) await BiometricDevice.updateOne({ _id: device._id }, { $set: { attStamp: String(req.query.Stamp).slice(0, 30) } }, { timestamps: false })
    return text(res, `OK: ${lines.length}`)
  }

  if (table === 'OPERLOG') {
    const users = parseUsers(lines)
    const $set = {}
    if (req.query.OpStamp || req.query.Stamp) $set.opStamp = String(req.query.OpStamp || req.query.Stamp).slice(0, 30)
    if (Object.keys(users).length) {
      const merged = { ...(device.deviceUsers || {}), ...users }
      const keys = Object.keys(merged)
      $set.deviceUsers = keys.length > 20_000 ? Object.fromEntries(keys.slice(-20_000).map((k) => [k, merged[k]])) : merged
    }
    if (Object.keys($set).length) await BiometricDevice.updateOne({ _id: device._id }, { $set }, { timestamps: false })
    return text(res, `OK: ${lines.length}`)
  }

  // Machine details ("~DeviceName=…,UserCount=…,FPCount=…").
  if (table === 'OPTIONS' || req.query.options) {
    const info = {}
    for (const pair of lines.join(',').split(',')) {
      const at = pair.indexOf('=')
      if (at > 0) info[pair.slice(0, at).replace(/^~/, '').trim().slice(0, 40)] = pair.slice(at + 1).trim().slice(0, 100)
    }
    const keep = ['DeviceName', 'FirmVer', 'FWVersion', 'UserCount', 'FPCount', 'FaceCount', 'TransactionCount', 'MAC', 'IPAddress', 'Platform']
    const picked = Object.fromEntries(keep.filter((k) => info[k]).map((k) => [k, info[k]]))
    if (Object.keys(picked).length) await BiometricDevice.updateOne({ _id: device._id }, { $set: { info: { ...(device.info || {}), ...picked } } }, { timestamps: false })
  }
  // Photos and anything else: accepted and ignored.
  text(res, `OK: ${lines.length}`)
}))

const RESEND_AFTER_MS = 3 * 60_000

// The machine asks for work. Up to 20 commands per poll; unanswered ones are sent again
// (3 tries), so a dropped connection never loses a command.
admsRoutes.get('/getrequest', asyncHandler(async (req, res) => {
  const device = await machine(req)
  if (!device) return text(res, 'Unknown device', 400)
  const $set = {}
  if (req.query.INFO) {
    const [firmware, users, fingerprints, logs, ip] = String(req.query.INFO).split(',')
    $set.info = { ...(device.info || {}), firmware: firmware?.slice(0, 60), users: Number(users) || 0, fingerprints: Number(fingerprints) || 0, logs: Number(logs) || 0, ip: ip?.slice(0, 40) }
  }
  const out = []
  if (device.status === 'active') {
    const now = Date.now()
    for (const c of device.commands) {
      if (out.length >= 20) break
      const due = c.status === 'queued' || (c.status === 'sent' && now - new Date(c.sentAt).getTime() > RESEND_AFTER_MS)
      if (!due) continue
      if (c.tries >= 3) {
        c.status = 'failed'
        c.result = 'No reply from the machine'
        continue
      }
      c.status = 'sent'
      c.tries += 1
      c.sentAt = new Date()
      out.push(`C:${c.id}:${c.cmd}`)
    }
  }
  if (out.length || device.isModified('commands')) {
    Object.assign(device, $set)
    await device.save({ timestamps: false })
  } else if (Object.keys($set).length) {
    await BiometricDevice.updateOne({ _id: device._id }, { $set }, { timestamps: false })
  }
  text(res, out.length ? `${out.join('\r\n')}\r\n` : 'OK')
}))

// Command results: "ID=12&Return=0&CMD=DATA" (one line per command).
admsRoutes.post('/devicecmd', asyncHandler(async (req, res) => {
  const device = await machine(req)
  if (!device) return text(res, 'Unknown device', 400)
  const body = typeof req.body === 'string' ? req.body : ''
  let changed = false
  let oldFormat = false
  for (const line of body.split(/\r?\n/).filter(Boolean)) {
    const params = new URLSearchParams(line.trim())
    const id = Number(params.get('ID'))
    const code = Number(params.get('Return'))
    const cmd = device.commands.find((c) => c.id === id)
    if (!cmd) continue
    changed = true
    cmd.doneAt = new Date()
    if (code >= 0) {
      cmd.status = 'done'
      cmd.result = 'OK'
      if (cmd.cmd.startsWith('DATA UPDATE USERINFO')) device.info = { ...(device.info || {}), userInfoOk: true }
    } else {
      cmd.status = 'failed'
      cmd.result = `Machine replied ${code}`
      // Older firmware does not know "DATA UPDATE USERINFO": switch to "DATA USER".
      if (cmd.cmd.startsWith('DATA UPDATE USERINFO') && !device.legacy && !device.info?.userInfoOk) oldFormat = true
    }
  }
  // …and every user command still waiting goes out in that format too.
  if (oldFormat) {
    device.legacy = true
    for (const c of device.commands) {
      if (c.status === 'done' || !c.cmd.startsWith('DATA UPDATE USERINFO')) continue
      c.cmd = c.cmd.replace('DATA UPDATE USERINFO', 'DATA USER')
      c.status = 'queued'
      c.tries = 0
      c.result = 'Retrying in the older format'
    }
  }
  if (changed) {
    device.markModified('info')
    await device.save({ timestamps: false })
  }
  text(res, 'OK')
}))

// Newer firmware pings during uploads; push 3.x machines also try these. Answer politely.
admsRoutes.all(['/ping', '/registry', '/push', '/rtdata', '/querydata'], (req, res) => text(res, 'OK'))
admsRoutes.use((req, res) => text(res, 'OK'))

/* ── Face kiosk ── */

export const kioskRoutes = Router()

const misses = new Map()
async function kioskFor(req) {
  const miss = misses.get(req.ip)
  if (miss && miss.count >= 30 && miss.until > Date.now()) throw httpError(429, 'Too many wrong kiosk links. Please wait 10 minutes.')
  const token = String(req.params.token || '').slice(0, 64)
  const device = token.length >= 16 && await BiometricDevice.findOne({ kind: 'kiosk', token, status: 'active' }, 'name location wings').lean()
  if (!device) {
    misses.set(req.ip, { count: (miss?.until > Date.now() ? miss.count : 0) + 1, until: Date.now() + 10 * 60_000 })
    if (misses.size > 5000) misses.clear()
    throw httpError(404, 'This kiosk link is not valid any more. Ask the office for the current link.')
  }
  const key = `${currentTenant()?.code || 'main'}:${device._id}`
  if (Date.now() - (seenAt.get(key) || 0) > 30_000) {
    seenAt.set(key, Date.now())
    await BiometricDevice.updateOne({ _id: device._id }, { $set: { lastSeenAt: new Date(), lastIp: req.ip } }, { timestamps: false })
  }
  return device
}

kioskRoutes.get('/:token', asyncHandler(async (req, res) => {
  const device = await kioskFor(req)
  const [settings, setting] = await Promise.all([bioSettings(), Setting.findOne({}, 'instituteName logo').lean()])
  res.json({ name: device.name, location: device.location, institute: setting?.instituteName || '', logo: setting?.logo || null, liveness: settings.faceLiveness, now: localStamp(new Date(), settings.timeZone) })
}))

kioskRoutes.post('/:token/punch', asyncHandler(async (req, res) => {
  const device = await kioskFor(req)
  const { descriptor, live } = req.body || {}
  if (!validDescriptor(descriptor)) throw httpError(422, 'No face was read. Please look at the camera.')
  const settings = await bioSettings()
  if (settings.faceLiveness && live !== true) throw httpError(422, 'Please blink so the kiosk knows it is a real person.')
  const found = await matchFace(descriptor, settings.faceThreshold)
  if (!found.person) {
    return res.json({ ok: false, message: found.ambiguous ? 'Not sure who this is. Please look straight at the camera and try again.' : 'Face not recognised. Please try again, or ask the office to enrol your face.' })
  }
  const person = found.person
  const result = await recordPunch({ person, at: new Date(), source: 'face', device: device._id, verify: 'face', extra: { score: Math.round(found.distance * 1000) / 1000 } }, settings)
  res.json({
    ok: true,
    duplicate: result.status === 'duplicate',
    name: person.doc.name,
    type: person.type,
    sub: person.type === 'student' ? person.doc.admissionNo : '',
    time: (result.status === 'duplicate' ? result.previous : result.time)?.slice(0, 5),
    kind: result.count > 1 ? 'out' : 'in',
    late: result.day?.lateMinutes || 0,
  })
}))
