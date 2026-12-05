// Seminars, webinars and live classes. Online ones get a Zoom meeting created
// automatically (zoom.js) or use any meeting link; offline ones have a venue.
// Students see the seminars meant for them (portal.js views) and can register.
import { Router } from 'express'
import { allow, staffOnly } from '../auth.js'
import { Batch, INSTITUTION_TYPES, Notice, Seminar, Setting } from '../models.js'
import { scopeOf } from '../scope.js'
import { asyncHandler, httpError, ymd } from '../util.js'
import { createZoomMeeting, deleteZoomMeeting, freshStartUrl, testZoom, updateZoomMeeting, zoomCredentials } from '../zoom.js'

const router = Router()
const editors = allow('teacher', 'counsellor')
const admins = allow() // admins and the super admin
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const FIELDS = ['title', 'description', 'speaker', 'date', 'start', 'durationMin', 'audience', 'wing', 'batches', 'mode', 'joinUrl', 'passcode', 'venue', 'record', 'recordingUrl']

// Seminars a staff user sees / may change: the whole institute's, their wing's or their classes'.
async function seminarScope(req, mode = 'read') {
  const scope = await scopeOf(req)
  if (scope.all) return {}
  const mine = [{ wing: { $in: scope.wings } }, { batches: { $in: scope.batchIds } }]
  return { $or: mode === 'read' ? [{ wing: null, batches: { $size: 0 } }, ...mine] : mine }
}

const endsAt = (s) => new Date(new Date(`${s.date}T${s.start}:00+05:30`).getTime() + (s.durationMin || 60) * 60_000)

// What staff get: no host link (fetched fresh when starting), registration count.
const staffView = (s) => {
  const { startUrl, registrations = [], ...rest } = s
  void startUrl
  return { ...rest, registered: registrations.length, over: endsAt(s) < new Date() }
}

async function clean(req, body, existing) {
  const data = {}
  for (const key of FIELDS) if (body[key] !== undefined) data[key] = body[key]
  const merged = { ...(existing || {}), ...data }
  if (!String(merged.title || '').trim()) throw httpError(422, 'Give the seminar a title.')
  if (!DATE.test(merged.date || '')) throw httpError(422, 'Choose the date.')
  if (!TIME.test(merged.start || '')) throw httpError(422, 'Choose the start time.')
  data.durationMin = Math.min(600, Math.max(10, Number(merged.durationMin) || 60))
  if (!['zoom', 'link', 'offline'].includes(merged.mode)) data.mode = 'zoom'
  if (data.joinUrl && !/^https?:\/\//i.test(data.joinUrl)) throw httpError(422, 'The meeting link must start with https://')
  if (data.recordingUrl && !/^https?:\/\//i.test(data.recordingUrl)) throw httpError(422, 'The recording link must start with https://')
  if ((merged.mode === 'link') && !merged.joinUrl) throw httpError(422, 'Paste the meeting link (Google Meet, Teams, YouTube Live…).')
  if (data.wing !== undefined && !INSTITUTION_TYPES.includes(data.wing)) data.wing = null
  data.record = merged.record === true || merged.record === 'true'

  // Who it is for: some classes (their wing follows), one wing, or (super admin) everyone.
  if (data.batches !== undefined || data.wing !== undefined || !existing) {
    const scope = await scopeOf(req)
    const ids = [...new Set((data.batches || merged.batches || []).map(String))].filter(Boolean)
    if (ids.length) {
      const batches = await Batch.find({ _id: { $in: ids } }, 'type').lean()
      if (batches.length !== ids.length || batches.some((b) => !scope.all && !scope.wings.includes(b.type))) throw httpError(404, 'Class not found in your wing.')
      data.batches = ids
      const wings = [...new Set(batches.map((b) => b.type))]
      data.wing = wings.length === 1 ? wings[0] : null
    } else {
      data.batches = []
      if (!scope.all) {
        data.wing = merged.wing || scope.wings[0]
        if (!scope.wings.includes(data.wing)) throw httpError(403, `You can only add seminars for the ${scope.wings.join(' / ')} wing.`)
      }
    }
  }
  return data
}

// Posts a notice about a new seminar (optional, ticked in the form).
async function announce(s, req) {
  const when = new Date(`${s.date}T${s.start}:00+05:30`).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full', timeStyle: 'short' })
  const how = s.mode === 'offline' ? `Venue: ${s.venue || 'to be announced'}` : 'Online - open Seminars in the portal and press Join 10 minutes before it starts.'
  const audience = s.audience === 'staff' ? 'staff' : s.audience === 'parents' ? 'parents' : s.audience === 'all' ? 'all' : 'students'
  const body = [`${s.title}${s.speaker ? ` by ${s.speaker}` : ''}`, `When: ${when} (${s.durationMin} min)`, how, s.description].filter(Boolean).join('\n')
  const batches = s.batches?.length ? s.batches : [null]
  await Notice.insertMany(batches.map((batch) => ({ title: `Seminar: ${s.title}`, body, audience, batch, createdBy: req.user.name })))
}

/* ── Zoom connection (per institute) ── */

router.get('/seminars/zoom', staffOnly, asyncHandler(async (req, res) => {
  const saved = (await Setting.findOne({}, 'zoom').lean())?.zoom || {}
  const creds = await zoomCredentials()
  res.json({
    connected: Boolean(creds),
    source: creds?.source || null,
    accountId: saved.accountId || '',
    clientId: saved.clientId || '',
    hostEmail: saved.hostEmail || '',
    hasSecret: Boolean(saved.clientSecret),
  })
}))

router.put('/seminars/zoom', admins, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const current = (await Setting.findOne({}, 'zoom').lean())?.zoom || {}
  const zoom = {
    accountId: String(b.accountId ?? current.accountId ?? '').trim(),
    clientId: String(b.clientId ?? current.clientId ?? '').trim(),
    // An empty secret field keeps the saved one.
    clientSecret: String(b.clientSecret || '').trim() || current.clientSecret || '',
    hostEmail: String(b.hostEmail ?? current.hostEmail ?? '').trim().toLowerCase(),
  }
  if (b.disconnect) Object.assign(zoom, { accountId: '', clientId: '', clientSecret: '', hostEmail: '' })
  await Setting.updateOne({}, { $set: { zoom } }, { upsert: true })
  res.json({ ok: true })
}))

router.post('/seminars/zoom/test', admins, asyncHandler(async (req, res) => res.json(await testZoom())))

/* ── Seminars ── */

router.get('/seminars', staffOnly, asyncHandler(async (req, res) => {
  const filter = { $and: [await seminarScope(req)] }
  if (req.query.when === 'past') filter.$and.push({ date: { $lt: ymd() } })
  else if (req.query.when !== 'all') filter.$and.push({ date: { $gte: ymd() } })
  const list = await Seminar.find(filter).populate('batches', 'name').sort({ date: req.query.when === 'past' ? -1 : 1, start: 1 }).limit(300).lean()
  res.json(list.map(staffView))
}))

router.get('/seminars/:id', staffOnly, asyncHandler(async (req, res) => {
  const s = await Seminar.findOne({ _id: req.params.id, ...(await seminarScope(req)) }).populate('batches', 'name').populate('registrations.student', 'name admissionNo batch').lean()
  if (!s) throw httpError(404, 'Seminar not found.')
  res.json({ ...staffView(s), registrations: s.registrations })
}))

router.post('/seminars', editors, asyncHandler(async (req, res) => {
  const data = await clean(req, req.body || {})
  data.createdBy = req.user.name
  if (data.mode === 'zoom') Object.assign(data, await createZoomMeeting(data))
  const s = await Seminar.create(data)
  if (req.body.announce) await announce(s.toObject(), req)
  res.status(201).json(staffView(s.toObject()))
}))

router.put('/seminars/:id', editors, asyncHandler(async (req, res) => {
  const s = await Seminar.findOne({ _id: req.params.id, ...(await seminarScope(req, 'write')) })
  if (!s) throw httpError(404, 'Seminar not found.')
  const before = s.toObject()
  const data = await clean(req, req.body || {}, before)
  Object.assign(s, data)
  const timing = ['title', 'date', 'start', 'durationMin', 'description', 'speaker', 'record'].some((k) => String(before[k] ?? '') !== String(s[k] ?? ''))
  if (s.mode === 'zoom') {
    if (!s.meetingId) Object.assign(s, await createZoomMeeting(s))
    else if (timing) await updateZoomMeeting(s.meetingId, s)
  } else if (before.mode === 'zoom' && before.meetingId) {
    // Moved off Zoom: remove the meeting there.
    await deleteZoomMeeting(before.meetingId)
    Object.assign(s, { meetingId: undefined, startUrl: undefined, ...(s.mode === 'offline' ? { joinUrl: undefined, passcode: undefined } : {}) })
  }
  await s.save()
  res.json(staffView(s.toObject()))
}))

// Cancel (kept, students see "Cancelled") or bring back.
router.post('/seminars/:id/cancel', editors, asyncHandler(async (req, res) => {
  const s = await Seminar.findOne({ _id: req.params.id, ...(await seminarScope(req, 'write')) })
  if (!s) throw httpError(404, 'Seminar not found.')
  s.status = req.body?.restore ? 'scheduled' : 'cancelled'
  await s.save()
  res.json(staffView(s.toObject()))
}))

router.delete('/seminars/:id', editors, asyncHandler(async (req, res) => {
  const s = await Seminar.findOne({ _id: req.params.id, ...(await seminarScope(req, 'write')) })
  if (!s) throw httpError(404, 'Seminar not found.')
  if (s.mode === 'zoom' && s.meetingId && endsAt(s) > new Date()) await deleteZoomMeeting(s.meetingId)
  await s.deleteOne()
  res.json({ ok: true })
}))

// The host's link to start the Zoom meeting (signed in as the host).
router.post('/seminars/:id/start', editors, asyncHandler(async (req, res) => {
  const s = await Seminar.findOne({ _id: req.params.id, ...(await seminarScope(req)) }).lean()
  if (!s) throw httpError(404, 'Seminar not found.')
  if (s.mode !== 'zoom' || !s.meetingId) return res.json({ url: s.joinUrl || null })
  res.json({ url: await freshStartUrl(s.meetingId).catch(() => s.startUrl) })
}))

export default router

/* ── Student / parent side (mounted in portal.js views) ── */

const forStudent = (student, role) => ({
  status: { $in: ['scheduled', 'cancelled'] },
  audience: { $in: role === 'parent' ? ['all', 'students', 'parents'] : ['all', 'students'] },
  $or: [{ wing: null, batches: { $size: 0 } }, { wing: student.batch?.type, batches: { $size: 0 } }, { batches: student.batch?._id }],
})

// Upcoming and recent seminars; the join link only shows from 15 minutes before.
export async function studentSeminars(student, role) {
  const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
  const list = await Seminar.find({ ...forStudent(student, role), date: { $gte: from } }, '-startUrl').sort({ date: 1, start: 1 }).limit(100).lean()
  const now = Date.now()
  return list.map(({ registrations = [], meetingId, ...s }) => {
    const startMs = new Date(`${s.date}T${s.start}:00+05:30`).getTime()
    const endMs = startMs + (s.durationMin || 60) * 60_000
    const live = s.status === 'scheduled' && now >= startMs - 15 * 60_000 && now <= endMs
    return {
      ...s,
      meetingId: live ? meetingId : undefined,
      joinUrl: live ? s.joinUrl : undefined,
      passcode: live ? s.passcode : undefined,
      live,
      over: now > endMs,
      registered: registrations.some((r) => String(r.student) === String(student._id)),
      registeredCount: registrations.length,
    }
  })
}

export async function toggleRegistration(student, id, role) {
  const s = await Seminar.findOne({ _id: id, ...forStudent(student, role) })
  if (!s) throw httpError(404, 'Seminar not found.')
  if (s.status === 'cancelled') throw httpError(422, 'This seminar was cancelled.')
  const i = s.registrations.findIndex((r) => String(r.student) === String(student._id))
  if (i >= 0) s.registrations.splice(i, 1)
  else s.registrations.push({ student: student._id, name: student.name })
  await s.save()
  return { registered: i < 0, registeredCount: s.registrations.length }
}
