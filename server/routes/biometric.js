// Biometric attendance for staff and admins: machines and kiosks, enrolment (machine
// IDs, faces, phones), the punch log, the staff attendance register, and each staff
// member's own attendance with phone fingerprint punches (WebAuthn + campus geofence).
import os from 'node:os'
import { Router } from 'express'
import jwt from 'jsonwebtoken'
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'
import { allow } from '../auth.js'
import { config } from '../config.js'
import { Batch, BiometricDevice, FaceProfile, PhoneCredential, Punch, Setting, Staff, StaffAttendance, Student, User } from '../models.js'
import { batchFilter, mergeWings, scopeOf, wingsListFilter } from '../scope.js'
import { asyncHandler, escapeRegex, httpError } from '../util.js'
import {
  bioIdTaken, bioSettings, checkGeofence, claimPunches, cleanBioSettings, forgetFaces, localStamp, matchFace,
  recomputeStaffDay, recordPunch, shiftFor, staffMonth, tzOffsetMinutes, validDescriptor,
} from '../biometric.js'
import { newKioskToken, ONLINE_MS, queueCommands, userCommand } from './biometric-public.js'

const router = Router()
const manage = allow('accountant')
const staffRoles = allow('teacher', 'accountant', 'counsellor')
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const BIO_ID = /^[1-9]\d{0,8}$/

// Machines, kiosks, faces and phones need the online server.
const central = (req, res, next) => (config.mode === 'desktop'
  ? res.status(403).json({ error: 'This works on the online portal, not in the desktop app.' })
  : next())

async function personFor(req, type, id) {
  if (type === 'staff') {
    const doc = await Staff.findOne({ _id: id, ...(await wingsListFilter(req)) }).lean()
    if (!doc) throw httpError(404, 'Staff member not found in your wing.')
    return { type, doc }
  }
  if (type === 'student') {
    const doc = await Student.findOne({ _id: id, ...(await batchFilter(req)) }).lean()
    if (!doc) throw httpError(404, 'Student not found in your wing.')
    return { type, doc }
  }
  throw httpError(422, 'Type must be staff or student.')
}

// Punches the user may see: staff of their wings, students of their batches; IDs not yet
// linked to anyone only for users who see the whole institute.
async function punchScope(req) {
  const scope = await scopeOf(req)
  if (scope.all) return {}
  const [staffIds, studentIds] = await Promise.all([
    Staff.distinct('_id', await wingsListFilter(req)),
    Student.distinct('_id', { batch: { $in: scope.batchIds } }),
  ])
  return { $or: [{ staff: { $in: staffIds } }, { student: { $in: studentIds } }] }
}

// Who a machine should know: active staff of its wings and active students of batches
// of its wings (a machine without wings serves the whole institute).
async function peopleForDevice(device) {
  const wings = device.wings?.length ? device.wings : null
  const batchIds = wings ? await Batch.distinct('_id', { type: { $in: wings } }) : null
  const [staff, students] = await Promise.all([
    Staff.find({ status: 'active', bioId: { $type: 'string' }, ...(wings ? { $or: [{ wings: { $in: wings } }, { wings: { $size: 0 } }, { wings: null }] } : {}) }, 'name bioId').lean(),
    Student.find({ status: 'active', bioId: { $type: 'string' }, ...(batchIds ? { batch: { $in: batchIds } } : {}) }, 'name bioId').lean(),
  ])
  return [...staff, ...students]
}

// After a machine ID is given to someone, every machine learns the name.
async function pushToMachines(people) {
  if (!people.length || config.mode === 'desktop') return
  const devices = await BiometricDevice.find({ kind: 'essl', status: 'active' }, 'legacy wings').lean()
  for (const device of devices) {
    await queueCommands(device._id, people.map((p) => ({ cmd: userCommand(device, p.bioId, p.name), label: `Add ${p.name} (${p.bioId})` })))
  }
}

const online = (d) => Boolean(d.lastSeenAt && Date.now() - new Date(d.lastSeenAt).getTime() < ONLINE_MS)
function deviceView(d) {
  const { commands = [], deviceUsers, ...rest } = d
  return {
    ...rest,
    online: online(d),
    queued: commands.filter((c) => c.status === 'queued' || c.status === 'sent').length,
    failed: commands.filter((c) => c.status === 'failed').length,
    machineUsers: deviceUsers ? Object.keys(deviceUsers).length : 0,
  }
}

/* ── Settings ── */

// Where a machine on the school network can reach this server: the server's own LAN
// addresses and the port the API listens on (the machine cannot use "localhost").
router.get('/biometric/connect-info', manage, (req, res) => {
  // Virtual adapters (Hyper-V, WSL, VirtualBox, Docker) are not on the school network.
  const lanIps = Object.entries(os.networkInterfaces())
    .filter(([name]) => !/vethernet|virtualbox|vmware|wsl|docker|loopback/i.test(name))
    .flatMap(([, list]) => list || [])
    .filter((a) => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))
    .map((a) => a.address)
  res.json({ lanIps, port: config.port, production: config.isProduction })
})

router.get('/biometric/settings', manage, asyncHandler(async (req, res) => {
  const settings = await bioSettings()
  res.json({ settings, offset: tzOffsetMinutes(settings.timeZone), now: localStamp(new Date(), settings.timeZone) })
}))

router.put('/biometric/settings', manage, asyncHandler(async (req, res) => {
  const settings = cleanBioSettings(req.body || {})
  await Setting.updateOne({}, { $set: { biometric: settings } }, { upsert: true })
  res.json({ settings })
}))

/* ── Today ── */

router.get('/biometric/today', manage, asyncHandler(async (req, res) => {
  const settings = await bioSettings()
  const now = localStamp(new Date(), settings.timeZone)
  const date = DATE.test(req.query.date || '') ? req.query.date : now.date
  const scope = await scopeOf(req)
  const staffList = await Staff.find({ status: 'active', ...(await wingsListFilter(req)) }).sort({ name: 1 }).lean()
  const month = await staffMonth(staffList, date.slice(0, 7), settings)
  const staff = { total: staffList.length, tracked: 0, P: 0, HD: 0, L: 0, A: 0, late: 0, waiting: 0 }
  const list = []
  for (const row of month.rows) {
    if (!row.tracked) continue
    staff.tracked++
    const day = row.days[date] || { code: '' }
    if (staff[day.code] !== undefined) staff[day.code]++
    if (day.late > 0) staff.late++
    if (!day.code) staff.waiting++
    list.push({ _id: row.staff._id, name: row.staff.name, designation: row.staff.designation, ...day })
  }
  const pScope = await punchScope(req)
  const studentFilter = { status: 'active', ...(scope.all ? {} : { batch: { $in: scope.batchIds } }) }
  const [studentsPunched, enrolledStudents, faceStudents, recent, devices] = await Promise.all([
    Punch.distinct('student', { date, student: { $ne: null }, ...pScope }),
    Student.countDocuments({ ...studentFilter, bioId: { $type: 'string' } }),
    FaceProfile.countDocuments({ student: { $in: await Student.distinct('_id', studentFilter) } }),
    Punch.find({ date, ...pScope }).sort({ at: -1 }).limit(30)
      .populate('staff', 'name designation').populate({ path: 'student', select: 'name admissionNo batch', populate: { path: 'batch', select: 'name' } }).populate('device', 'name').lean(),
    BiometricDevice.find(await wingsListFilter(req), '-commands -deviceUsers').sort({ kind: 1, name: 1 }).lean(),
  ])
  res.json({
    date,
    now,
    staff,
    staffList: list,
    students: { punched: studentsPunched.length, enrolled: Math.max(enrolledStudents, faceStudents) },
    recent,
    devices: devices.map((d) => ({ _id: d._id, name: d.name, kind: d.kind, status: d.status, online: online(d), lastSeenAt: d.lastSeenAt, location: d.location })),
  })
}))

/* ── Machines and kiosks ── */

router.get('/biometric/devices', manage, asyncHandler(async (req, res) => {
  const devices = await BiometricDevice.find(await wingsListFilter(req)).sort({ status: -1, kind: 1, name: 1 }).lean()
  // Unknown machines knocking are visible to everyone who manages devices.
  const scope = await scopeOf(req)
  const pending = scope.all ? [] : await BiometricDevice.find({ status: 'pending' }).lean()
  res.json([...devices, ...pending.filter((p) => !devices.some((d) => String(d._id) === String(p._id)))].map(deviceView))
}))

router.get('/biometric/devices/:id', manage, asyncHandler(async (req, res) => {
  const device = await BiometricDevice.findOne({ _id: req.params.id, $or: [await wingsListFilter(req), { status: 'pending' }] }).lean()
  if (!device) throw httpError(404, 'Device not found.')
  const unknown = await Punch.aggregate([
    { $match: { device: device._id, staff: null, student: null } },
    { $group: { _id: '$bioId', count: { $sum: 1 }, last: { $max: '$at' } } },
    { $sort: { last: -1 } },
    { $limit: 200 },
  ])
  res.json({
    ...deviceView(device),
    commands: (device.commands || []).slice(-100).reverse(),
    unknownIds: unknown.map((u) => ({ bioId: u._id, count: u.count, last: u.last, machineName: device.deviceUsers?.[u._id] || '' })),
  })
}))

router.post('/biometric/devices', manage, central, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const kind = b.kind === 'kiosk' ? 'kiosk' : 'essl'
  const name = String(b.name || '').trim().slice(0, 60)
  if (!name) throw httpError(422, 'Give the device a name, e.g. "Main gate".')
  const data = {
    name,
    location: String(b.location || '').trim().slice(0, 80) || undefined,
    wings: (await mergeWings(req, b.wings, [])) || [],
    acceptFrom: DATE.test(b.acceptFrom || '') ? b.acceptFrom : localStamp(new Date(), (await bioSettings()).timeZone).date,
    createdBy: req.user.name,
  }
  if (kind === 'essl') {
    const serialNo = String(b.serialNo || '').trim().toUpperCase()
    if (!/^[A-Z0-9_-]{4,40}$/.test(serialNo)) throw httpError(422, 'Enter the machine\'s serial number (SN), printed on its label and shown under Menu → System Info.')
    const existing = await BiometricDevice.findOne({ kind: 'essl', serialNo })
    if (existing && existing.status !== 'pending') throw httpError(409, `This machine is already added as "${existing.name}".`)
    // The machine already knocked: approve that record.
    if (existing) {
      Object.assign(existing, data, { status: 'active' })
      await existing.save()
      return res.status(201).json(deviceView(existing.toObject()))
    }
    const device = await BiometricDevice.create({ ...data, kind, serialNo, status: 'active' })
    return res.status(201).json(deviceView(device.toObject()))
  }
  const device = await BiometricDevice.create({ ...data, kind, token: newKioskToken(), status: 'active' })
  res.status(201).json(deviceView(device.toObject()))
}))

router.put('/biometric/devices/:id', manage, asyncHandler(async (req, res) => {
  const device = await BiometricDevice.findOne({ _id: req.params.id, $or: [await wingsListFilter(req), { status: 'pending' }] })
  if (!device) throw httpError(404, 'Device not found.')
  const b = req.body || {}
  if (b.name !== undefined) device.name = String(b.name).trim().slice(0, 60) || device.name
  if (b.location !== undefined) device.location = String(b.location).trim().slice(0, 80)
  if (b.wings !== undefined) device.wings = (await mergeWings(req, b.wings, device.wings)) || []
  if (['active', 'disabled'].includes(b.status)) device.status = b.status
  if (b.acceptFrom !== undefined) device.acceptFrom = DATE.test(b.acceptFrom) ? b.acceptFrom : undefined
  await device.save()
  res.json(deviceView(device.toObject()))
}))

router.delete('/biometric/devices/:id', manage, asyncHandler(async (req, res) => {
  const device = await BiometricDevice.findOneAndDelete({ _id: req.params.id, $or: [await wingsListFilter(req), { status: 'pending' }] })
  if (!device) throw httpError(404, 'Device not found.')
  res.json({ ok: true, name: device.name })
}))

router.post('/biometric/devices/:id/token', manage, central, asyncHandler(async (req, res) => {
  const device = await BiometricDevice.findOneAndUpdate({ _id: req.params.id, kind: 'kiosk', ...(await wingsListFilter(req)) }, { $set: { token: newKioskToken() } }, { returnDocument: 'after' }).lean()
  if (!device) throw httpError(404, 'Kiosk not found.')
  res.json(deviceView(device))
}))

router.post('/biometric/devices/:id/command', manage, central, asyncHandler(async (req, res) => {
  const device = await BiometricDevice.findOne({ _id: req.params.id, kind: 'essl', ...(await wingsListFilter(req)) })
  if (!device) throw httpError(404, 'Machine not found.')
  const action = String(req.body?.action || '')
  if (action === 'clear') {
    device.commands = device.commands.filter((c) => c.status === 'done' || c.status === 'failed')
    await device.save()
    return res.json({ ok: true, message: 'Waiting commands removed.' })
  }
  if (device.status !== 'active') throw httpError(409, 'Approve the machine first.')
  if (action === 'push-users') {
    const people = await peopleForDevice(device)
    if (!people.length) throw httpError(422, 'Nobody has a machine ID yet. Give IDs under Enrolment first.')
    const added = await queueCommands(device._id, people.map((p) => ({ cmd: userCommand(device, p.bioId, p.name), label: `Add ${p.name} (${p.bioId})` })))
    return res.json({ ok: true, message: `${added || 'No new'} user${added === 1 ? '' : 's'} queued. The machine picks them up within a minute; then enrol each fingerprint / face on the machine under that ID.` })
  }
  if (action === 'resync') {
    // Stamp 0 + CHECK: the machine re-reads its settings and uploads every punch it holds
    // (ones already saved are skipped).
    await BiometricDevice.updateOne({ _id: device._id }, { $set: { attStamp: '0' } })
    await queueCommands(device._id, [{ cmd: 'CHECK', label: 'Upload all punches again' }])
    return res.json({ ok: true, message: 'The machine will upload all punches it holds. Punches before the "accept from" date are still ignored.' })
  }
  const simple = { reboot: ['REBOOT', 'Restart the machine'], info: ['INFO', 'Report machine details'] }[action]
  if (!simple) throw httpError(422, 'Unknown action.')
  await queueCommands(device._id, [{ cmd: simple[0], label: simple[1] }])
  res.json({ ok: true, message: `"${simple[1]}" queued.` })
}))

/* ── Enrolment: machine IDs, faces, phones ── */

router.get('/biometric/people', manage, asyncHandler(async (req, res) => {
  const type = req.query.type === 'student' ? 'student' : 'staff'
  const rx = req.query.q ? new RegExp(escapeRegex(String(req.query.q).slice(0, 60)), 'i') : null
  let people
  if (type === 'staff') {
    people = await Staff.find({ status: 'active', ...(await wingsListFilter(req)), ...(rx ? { $or: [{ name: rx }, { bioId: rx }, { designation: rx }] } : {}) }, 'name designation department bioId shift punchAnywhere wings').sort({ name: 1 }).lean()
  } else {
    const conditions = [await batchFilter(req), { status: 'active' }]
    if (req.query.batch) conditions.push({ batch: String(req.query.batch) })
    if (rx) conditions.push({ $or: [{ name: rx }, { admissionNo: rx }, { bioId: rx }] })
    if (!req.query.batch && !rx) return res.json({ type, people: [], needFilter: true })
    people = await Student.find({ $and: conditions }, 'name admissionNo rollNo batch bioId photo').populate('batch', 'name').sort({ rollNo: 1, name: 1 }).limit(500).lean()
  }
  const ids = people.map((p) => p._id)
  const [faces, phones] = await Promise.all([
    FaceProfile.find({ [type]: { $in: ids } }, `${type} descriptors updatedAt`).lean(),
    type === 'staff' ? PhoneCredential.find({ staff: { $in: ids } }, 'staff name lastUsedAt createdAt').lean() : [],
  ])
  const faceOf = new Map(faces.map((f) => [String(f[type]), { samples: f.descriptors.length, at: f.updatedAt }]))
  const phonesOf = {}
  for (const p of phones) (phonesOf[String(p.staff)] ||= []).push({ _id: p._id, name: p.name, lastUsedAt: p.lastUsedAt, createdAt: p.createdAt })
  res.json({ type, people: people.map((p) => ({ ...p, face: faceOf.get(String(p._id)) || null, phones: phonesOf[String(p._id)] || [] })) })
}))

router.put('/biometric/people/:type/:id', manage, asyncHandler(async (req, res) => {
  const person = await personFor(req, req.params.type, req.params.id)
  const Model = person.type === 'staff' ? Staff : Student
  const b = req.body || {}
  const $set = {}
  const $unset = {}
  let newId = null
  if (b.bioId !== undefined) {
    const bioId = String(b.bioId ?? '').trim().replace(/^0+(?=\d)/, '')
    if (!bioId) $unset.bioId = 1
    else {
      if (!BIO_ID.test(bioId)) throw httpError(422, 'Machine ID must be a number of up to 9 digits (no leading zero).')
      const taken = await bioIdTaken(bioId, { type: person.type, id: person.doc._id })
      if (taken) throw httpError(409, `Machine ID ${bioId} is already given to ${taken}.`)
      if (bioId !== person.doc.bioId) newId = bioId
      $set.bioId = bioId
    }
  }
  if (person.type === 'staff') {
    if (b.shift !== undefined) $set.shift = String(b.shift || '')
    if (b.punchAnywhere !== undefined) $set.punchAnywhere = Boolean(b.punchAnywhere)
  }
  const update = { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) }
  if (!Object.keys(update).length) return res.json(person.doc)
  const doc = await Model.findByIdAndUpdate(person.doc._id, update, { returnDocument: 'after' }).lean()
  let claimed = 0
  if (newId) {
    claimed = await claimPunches(newId, { type: person.type, doc }, await bioSettings())
    await pushToMachines([{ name: doc.name, bioId: newId }])
  }
  // A new shift changes how late / half day are worked out for this month's days.
  if (person.type === 'staff' && b.shift !== undefined && b.shift !== person.doc.shift) {
    const settings = await bioSettings()
    const from = `${localStamp(new Date(), settings.timeZone).date.slice(0, 7)}-01`
    for (const r of await StaffAttendance.find({ staff: doc._id, date: { $gte: from } }, 'date').lean()) await recomputeStaffDay(doc._id, r.date, settings)
  }
  res.json({ ...doc, claimed })
}))

// Gives the next free machine IDs to everyone (of the type / batch) without one.
router.post('/biometric/people/assign-ids', manage, asyncHandler(async (req, res) => {
  const type = req.body?.type === 'student' ? 'student' : 'staff'
  const Model = type === 'staff' ? Staff : Student
  const filter = type === 'staff'
    ? { status: 'active', ...(await wingsListFilter(req)) }
    : { $and: [await batchFilter(req), { status: 'active' }, ...(req.body?.batch ? [{ batch: String(req.body.batch) }] : [])] }
  const people = await Model.find({ ...filter, bioId: { $not: { $type: 'string' } } }, 'name').sort(type === 'staff' ? { name: 1 } : { batch: 1, rollNo: 1, name: 1 }).limit(5000).lean()
  if (!people.length) return res.json({ assigned: 0 })
  const used = new Set([...(await Staff.distinct('bioId')), ...(await Student.distinct('bioId'))].filter(Boolean))
  let next = type === 'staff' ? 1001 : 100001
  const assigned = []
  for (const p of people) {
    while (used.has(String(next))) next++
    used.add(String(next))
    assigned.push({ _id: p._id, name: p.name, bioId: String(next) })
  }
  await Model.bulkWrite(assigned.map((a) => ({ updateOne: { filter: { _id: a._id }, update: { $set: { bioId: a.bioId } } } })))
  // Punches that came in under these IDs before anyone had them now count.
  const settings = await bioSettings()
  const waiting = new Set(await Punch.distinct('bioId', { staff: null, student: null, bioId: { $in: assigned.map((a) => a.bioId) } }))
  for (const a of assigned.filter((x) => waiting.has(x.bioId))) {
    await claimPunches(a.bioId, { type, doc: { ...a, ...(type === 'student' ? await Student.findById(a._id, 'batch status').lean() : {}) } }, settings)
  }
  await pushToMachines(assigned)
  res.json({ assigned: assigned.length, first: assigned[0].bioId, last: assigned[assigned.length - 1].bioId })
}))

router.post('/biometric/people/:type/:id/face', manage, central, asyncHandler(async (req, res) => {
  const person = await personFor(req, req.params.type, req.params.id)
  const descriptors = Array.isArray(req.body?.descriptors) ? req.body.descriptors.slice(0, 10) : []
  if (!descriptors.length || !descriptors.every(validDescriptor)) throw httpError(422, 'No face samples were received. Capture the face again.')
  const rounded = descriptors.map((d) => d.map((x) => Math.round(x * 100000) / 100000))
  // All samples must be the same person.
  for (let i = 0; i < rounded.length; i++) {
    for (let j = i + 1; j < rounded.length; j++) {
      const d = Math.sqrt(rounded[i].reduce((s, x, k) => s + (x - rounded[j][k]) ** 2, 0))
      if (d > 0.6) throw httpError(422, 'The samples look like different people. Make sure only one person is in front of the camera and capture again.')
    }
  }
  const settings = await bioSettings()
  if (!req.body?.force) {
    for (const d of rounded) {
      const found = await matchFace(d, settings.faceThreshold, { except: { type: person.type, id: person.doc._id } })
      const other = found.person || found.nearest
      if (other) throw Object.assign(httpError(409, `This face looks like ${other.doc.name}, who is already enrolled. If you are sure it is ${person.doc.name}, save anyway.`), { conflict: other.doc.name })
    }
  }
  await FaceProfile.findOneAndUpdate({ [person.type]: person.doc._id }, { $set: { descriptors: rounded, by: req.user.name } }, { upsert: true })
  forgetFaces()
  res.json({ ok: true, samples: rounded.length })
}))

router.delete('/biometric/people/:type/:id/face', manage, asyncHandler(async (req, res) => {
  const person = await personFor(req, req.params.type, req.params.id)
  await FaceProfile.deleteOne({ [person.type]: person.doc._id })
  forgetFaces()
  res.json({ ok: true })
}))

router.delete('/biometric/people/staff/:id/phones', manage, asyncHandler(async (req, res) => {
  const person = await personFor(req, 'staff', req.params.id)
  const { deletedCount } = await PhoneCredential.deleteMany({ staff: person.doc._id })
  res.json({ ok: true, removed: deletedCount })
}))

/* ── Punch log ── */

router.get('/biometric/punches', manage, asyncHandler(async (req, res) => {
  const settings = await bioSettings()
  const today = localStamp(new Date(), settings.timeZone).date
  const from = DATE.test(req.query.from || '') ? req.query.from : today
  const to = DATE.test(req.query.to || '') ? req.query.to : from
  const conditions = [{ date: { $gte: from, $lte: to } }, await punchScope(req)]
  if (['device', 'face', 'phone', 'manual'].includes(req.query.source)) conditions.push({ source: req.query.source })
  if (req.query.type === 'staff') conditions.push({ staff: { $ne: null } })
  if (req.query.type === 'student') conditions.push({ student: { $ne: null } })
  if (req.query.type === 'unknown') conditions.push({ staff: null, student: null })
  if (req.query.q) {
    const rx = new RegExp(escapeRegex(String(req.query.q).slice(0, 60)), 'i')
    const [staffIds, studentIds] = await Promise.all([Staff.distinct('_id', { $or: [{ name: rx }, { bioId: rx }] }), Student.distinct('_id', { $or: [{ name: rx }, { admissionNo: rx }, { bioId: rx }] })])
    conditions.push({ $or: [{ staff: { $in: staffIds } }, { student: { $in: studentIds } }, { bioId: String(req.query.q).trim() }] })
  }
  const punches = await Punch.find({ $and: conditions }).sort({ at: -1 }).limit(1000)
    .populate('staff', 'name designation bioId').populate({ path: 'student', select: 'name admissionNo bioId batch', populate: { path: 'batch', select: 'name' } }).populate('device', 'name kind').lean()
  res.json({ from, to, punches, capped: punches.length >= 1000 })
}))

// A punch entered by hand (forgot to punch, machine was down).
router.post('/biometric/punches', manage, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const person = await personFor(req, b.type, b.id)
  const settings = await bioSettings()
  const today = localStamp(new Date(), settings.timeZone).date
  if (!DATE.test(b.date || '') || b.date > today) throw httpError(422, 'Choose a date up to today.')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time || '')) throw httpError(422, 'Enter the time as HH:MM.')
  const result = await recordPunch({ person, date: b.date, time: `${b.time}:00`, source: 'manual', verify: 'manual', extra: { note: String(b.note || '').trim().slice(0, 200) || undefined, by: req.user.name } }, settings)
  if (result.status === 'duplicate') throw httpError(409, `${person.doc.name} already has a punch at ${result.previous?.slice(0, 5)} (within ${settings.duplicateMinutes} minutes).`)
  res.status(201).json({ ok: true, name: person.doc.name, date: b.date, time: b.time })
}))

router.delete('/biometric/punches/:id', manage, asyncHandler(async (req, res) => {
  const punch = await Punch.findOneAndDelete({ _id: req.params.id, ...(await punchScope(req)) }).lean()
  if (!punch) throw httpError(404, 'Punch not found.')
  if (punch.staff) await recomputeStaffDay(punch.staff, punch.date, await bioSettings())
  res.json({ ok: true })
}))

// Machine IDs that punched but are not linked to anyone yet.
router.get('/biometric/unknown-ids', manage, asyncHandler(async (req, res) => {
  const scope = await scopeOf(req)
  if (!scope.all) return res.json([])
  const rows = await Punch.aggregate([
    { $match: { staff: null, student: null, bioId: { $type: 'string' } } },
    { $group: { _id: '$bioId', count: { $sum: 1 }, first: { $min: '$date' }, last: { $max: '$at' }, devices: { $addToSet: '$device' } } },
    { $sort: { last: -1 } },
    { $limit: 300 },
  ])
  const devices = await BiometricDevice.find({ _id: { $in: rows.flatMap((r) => r.devices) } }, 'name deviceUsers').lean()
  res.json(rows.map((r) => {
    const mine = devices.filter((d) => r.devices.some((x) => String(x) === String(d._id)))
    return { bioId: r._id, count: r.count, first: r.first, last: r.last, devices: mine.map((d) => d.name), machineName: mine.map((d) => d.deviceUsers?.[r._id]).find(Boolean) || '' }
  }))
}))

router.post('/biometric/unknown-ids/link', manage, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const bioId = String(b.bioId || '').trim()
  if (!/^\w{1,24}$/.test(bioId)) throw httpError(422, 'Invalid machine ID.')
  const person = await personFor(req, b.type, b.id)
  const taken = await bioIdTaken(bioId, { type: person.type, id: person.doc._id })
  if (taken) throw httpError(409, `Machine ID ${bioId} is already given to ${taken}.`)
  if (person.doc.bioId && person.doc.bioId !== bioId && !b.replace) throw httpError(409, `${person.doc.name} already has machine ID ${person.doc.bioId}. Tick "replace" to change it.`)
  const Model = person.type === 'staff' ? Staff : Student
  const doc = await Model.findByIdAndUpdate(person.doc._id, { $set: { bioId } }, { returnDocument: 'after' }).lean()
  const claimed = await claimPunches(bioId, { type: person.type, doc }, await bioSettings())
  res.json({ ok: true, claimed, name: doc.name })
}))

/* ── Staff attendance register ── */

router.get('/staff-attendance', manage, asyncHandler(async (req, res) => {
  const settings = await bioSettings()
  const now = localStamp(new Date(), settings.timeZone)
  const date = DATE.test(req.query.date || '') ? req.query.date : now.date
  const staffList = await Staff.find({ status: 'active', ...(await wingsListFilter(req)) }).sort({ name: 1 }).lean()
  const [month, punches] = await Promise.all([
    staffMonth(staffList, date.slice(0, 7), settings),
    Punch.find({ date, staff: { $in: staffList.map((s) => s._id) } }, 'staff time source').sort({ time: 1 }).lean(),
  ])
  const records = await StaffAttendance.find({ date, staff: { $in: staffList.map((s) => s._id) } }).lean()
  const recOf = new Map(records.map((r) => [String(r.staff), r]))
  const punchesOf = {}
  for (const p of punches) (punchesOf[String(p.staff)] ||= []).push({ time: p.time.slice(0, 5), source: p.source })
  res.json({
    date,
    today: now.date,
    shifts: settings.shifts,
    rows: month.rows.map((r) => ({
      staff: { _id: r.staff._id, name: r.staff.name, designation: r.staff.designation, department: r.staff.department, bioId: r.staff.bioId },
      shift: shiftFor(r.staff, settings),
      tracked: r.tracked,
      code: r.days[date]?.code || '',
      record: recOf.get(String(r.staff._id)) || null,
      punches: punchesOf[String(r.staff._id)] || [],
    })),
  })
}))

// Sets a day by hand (leave, correction). "auto" goes back to what the punches say.
router.put('/staff-attendance', manage, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const person = await personFor(req, 'staff', b.staff)
  if (!DATE.test(b.date || '')) throw httpError(422, 'Choose a date.')
  const settings = await bioSettings()
  if (b.status === 'auto') {
    await StaffAttendance.updateOne({ staff: person.doc._id, date: b.date }, { $set: { manual: false }, $unset: { note: 1, by: 1 } })
    const day = await recomputeStaffDay(person.doc._id, b.date, settings)
    return res.json(day || { staff: person.doc._id, date: b.date, status: null })
  }
  if (!['P', 'HD', 'A', 'L'].includes(b.status)) throw httpError(422, 'Status must be P, HD, A or L.')
  const day = await StaffAttendance.findOneAndUpdate(
    { staff: person.doc._id, date: b.date },
    { $set: { status: b.status, manual: true, note: String(b.note || '').trim().slice(0, 200) || undefined, by: req.user.name }, $setOnInsert: { punches: 0, lateMinutes: 0, earlyMinutes: 0 } },
    { upsert: true, returnDocument: 'after' },
  ).lean()
  res.json(day)
}))

router.get('/staff-attendance/month', manage, asyncHandler(async (req, res) => {
  const settings = await bioSettings()
  const month = MONTH.test(req.query.month || '') ? req.query.month : localStamp(new Date(), settings.timeZone).date.slice(0, 7)
  const staffList = await Staff.find({ status: 'active', ...(await wingsListFilter(req)) }).sort({ name: 1 }).lean()
  const data = await staffMonth(staffList, month, settings)
  res.json({
    ...data,
    latesPerHalfDay: settings.latesPerHalfDay,
    rows: data.rows.map((r) => ({ ...r, staff: { _id: r.staff._id, name: r.staff.name, designation: r.staff.designation, bioId: r.staff.bioId } })),
  })
}))

/* ── My attendance + phone fingerprint punches ── */

async function myStaff(req) {
  const user = await User.findById(req.user.id, 'staff name loginId').lean()
  const staff = user?.staff && await Staff.findById(user.staff).lean()
  if (!staff) throw httpError(409, 'Your login is not linked to a staff record. Ask the office to link it (Staff Directory → login).')
  return { user, staff }
}

// WebAuthn needs the exact site address the phone is on.
const rpIdOf = (req) => req.hostname
const originsOf = (req) => [`https://${req.get('host')}`, `http://${req.get('host')}`]
const challengeToken = (payload) => jwt.sign(payload, config.auth.jwtSecret, { expiresIn: '5m' })
function readChallenge(token, purpose, userId) {
  try {
    const p = jwt.verify(String(token || ''), config.auth.jwtSecret)
    if (p.p === purpose && p.u === userId) return p.c
  } catch {
    // expired or tampered
  }
  throw httpError(422, 'This request took too long. Please try again.')
}

router.get('/my-attendance', staffRoles, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id, 'staff').lean()
  const staff = user?.staff && await Staff.findById(user.staff).lean()
  if (!staff) return res.json({ linked: false })
  const settings = await bioSettings()
  const now = localStamp(new Date(), settings.timeZone)
  const month = MONTH.test(req.query.month || '') ? req.query.month : now.date.slice(0, 7)
  const [data, punches, phones, face] = await Promise.all([
    staffMonth([staff], month, settings),
    Punch.find({ staff: staff._id, date: now.date }, 'time source').sort({ time: 1 }).lean(),
    PhoneCredential.find({ staff: staff._id }, 'name createdAt lastUsedAt').lean(),
    FaceProfile.exists({ staff: staff._id }),
  ])
  res.json({
    linked: true,
    staff: { _id: staff._id, name: staff.name, designation: staff.designation, bioId: staff.bioId, punchAnywhere: staff.punchAnywhere },
    shift: shiftFor(staff, settings),
    now,
    month,
    row: data.rows[0],
    dates: data.dates,
    today: { punches: punches.map((p) => ({ time: p.time.slice(0, 5), source: p.source })), code: data.rows[0].days[now.date]?.code || '' },
    phone: {
      enabled: settings.phonePunch && config.mode !== 'desktop',
      geofence: settings.locations.length > 0 && !staff.punchAnywhere,
      places: settings.locations.map((l) => l.name),
      registered: phones,
      canAdd: phones.length < settings.phonesPerStaff,
    },
    face: Boolean(face),
  })
}))

router.post('/my-attendance/phone/options', staffRoles, central, asyncHandler(async (req, res) => {
  const { user, staff } = await myStaff(req)
  const settings = await bioSettings()
  if (!settings.phonePunch) throw httpError(403, 'Phone punches are switched off. Use the attendance machine.')
  const creds = await PhoneCredential.find({ staff: staff._id }, 'credId transports').lean()
  if (creds.length >= settings.phonesPerStaff) throw httpError(409, 'A phone is already registered for you. Ask the office to reset it if you changed phones.')
  const institute = (await Setting.findOne({}, 'instituteName').lean())?.instituteName || 'Smart Campus'
  const options = await generateRegistrationOptions({
    rpName: institute,
    rpID: rpIdOf(req),
    userName: user.loginId,
    userID: new TextEncoder().encode(String(user._id)),
    userDisplayName: user.name,
    attestationType: 'none',
    excludeCredentials: creds.map((c) => ({ id: c.credId, transports: c.transports })),
    // The phone's own fingerprint / face unlock, not a USB key or another phone.
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    timeout: 120_000,
  })
  res.json({ options, token: challengeToken({ c: options.challenge, u: req.user.id, p: 'reg' }) })
}))

router.post('/my-attendance/phone/register', staffRoles, central, asyncHandler(async (req, res) => {
  const { user, staff } = await myStaff(req)
  const settings = await bioSettings()
  const challenge = readChallenge(req.body?.token, 'reg', req.user.id)
  if (await PhoneCredential.countDocuments({ staff: staff._id }) >= settings.phonesPerStaff) throw httpError(409, 'A phone is already registered for you.')
  let verification
  try {
    verification = await verifyRegistrationResponse({ response: req.body?.response, expectedChallenge: challenge, expectedOrigin: originsOf(req), expectedRPID: rpIdOf(req), requireUserVerification: true })
  } catch (error) {
    throw httpError(422, `The phone could not be registered: ${error.message}`)
  }
  if (!verification.verified) throw httpError(422, 'The phone could not be verified. Please try again.')
  const cred = verification.registrationInfo.credential
  await PhoneCredential.create({
    user: user._id,
    staff: staff._id,
    credId: cred.id,
    publicKey: Buffer.from(cred.publicKey),
    counter: cred.counter,
    transports: cred.transports || [],
    name: String(req.body?.name || '').trim().slice(0, 60) || 'Phone',
  })
  res.status(201).json({ ok: true })
}))

router.post('/my-attendance/punch/options', staffRoles, central, asyncHandler(async (req, res) => {
  const { staff } = await myStaff(req)
  const settings = await bioSettings()
  if (!settings.phonePunch) throw httpError(403, 'Phone punches are switched off. Use the attendance machine.')
  // Location first, so nobody is asked for a fingerprint that cannot count.
  const fence = checkGeofence(settings, staff, { lat: Number(req.body?.lat), lng: Number(req.body?.lng), accuracy: Number(req.body?.accuracy) })
  if (!fence.ok) throw httpError(403, fence.message)
  const creds = await PhoneCredential.find({ staff: staff._id }, 'credId transports').lean()
  if (!creds.length) throw httpError(409, 'Register this phone first.')
  const options = await generateAuthenticationOptions({ rpID: rpIdOf(req), allowCredentials: creds.map((c) => ({ id: c.credId, transports: c.transports })), userVerification: 'required', timeout: 120_000 })
  res.json({ options, token: challengeToken({ c: options.challenge, u: req.user.id, p: 'auth' }) })
}))

router.post('/my-attendance/punch', staffRoles, central, asyncHandler(async (req, res) => {
  const { staff } = await myStaff(req)
  const settings = await bioSettings()
  if (!settings.phonePunch) throw httpError(403, 'Phone punches are switched off.')
  const challenge = readChallenge(req.body?.token, 'auth', req.user.id)
  const response = req.body?.response
  const cred = response?.id && await PhoneCredential.findOne({ staff: staff._id, credId: String(response.id) })
  if (!cred) throw httpError(403, 'This phone is not registered for you. Register it first, or ask the office to reset your phone.')
  const pos = { lat: Number(req.body?.lat), lng: Number(req.body?.lng), accuracy: Number(req.body?.accuracy) }
  const fence = checkGeofence(settings, staff, pos)
  if (!fence.ok) throw httpError(403, fence.message)
  let verification
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: originsOf(req),
      expectedRPID: rpIdOf(req),
      credential: { id: cred.credId, publicKey: new Uint8Array(cred.publicKey), counter: cred.counter, transports: cred.transports },
      requireUserVerification: true,
    })
  } catch (error) {
    throw httpError(403, `Fingerprint check failed: ${error.message}`)
  }
  if (!verification.verified) throw httpError(403, 'Fingerprint check failed. Please try again.')
  cred.counter = verification.authenticationInfo.newCounter
  cred.lastUsedAt = new Date()
  await cred.save()
  const hasPos = Number.isFinite(pos.lat) && Number.isFinite(pos.lng)
  const result = await recordPunch({
    person: { type: 'staff', doc: staff },
    at: new Date(),
    source: 'phone',
    verify: 'phone',
    extra: hasPos ? { lat: pos.lat, lng: pos.lng, accuracy: Number.isFinite(pos.accuracy) ? Math.round(pos.accuracy) : undefined, distance: fence.distance } : {},
  }, settings)
  res.json({
    ok: true,
    duplicate: result.status === 'duplicate',
    time: (result.status === 'duplicate' ? result.previous : result.time)?.slice(0, 5),
    kind: result.count > 1 ? 'out' : 'in',
    place: fence.place,
    day: result.day,
  })
}))

export default router
