// Biometric attendance engine. Punches arrive from eSSL / ZKTeco machines (ADMS push),
// the face kiosk, staff phones (fingerprint / face unlock through WebAuthn) or by hand,
// and all of them go through savePunches(). A staff member's day (in / out, late,
// half day) is recomputed from that day's punches; a student's first punch of the day
// marks them present in the class register.
import crypto from 'node:crypto'
import { Attendance, CalendarEvent, FaceProfile, PhoneCredential, Punch, Setting, Staff, StaffAttendance, Student } from './models.js'
import { currentTenant } from './tenancy.js'

/* ── Settings ── */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export const BIO_DEFAULTS = {
  timeZone: 'Asia/Kolkata',
  shifts: [{ id: 'general', name: 'General', start: '09:00', end: '17:00', graceMinutes: 10, halfDayAfter: '11:00', fullDayHours: 6 }],
  weeklyOff: [0], // 0 = Sunday … 6 = Saturday
  latesPerHalfDay: 0, // e.g. 3 = every 3 late marks cost half a day's pay; 0 = off
  duplicateMinutes: 2, // the same person punching again within this gap is ignored
  studentMarksPresent: true,
  phonePunch: true,
  phonesPerStaff: 1,
  locations: [], // campus geofences for phone punches: { name, lat, lng, radius }
  faceThreshold: 0.5, // face-api descriptor distance; lower = stricter
  faceLiveness: true, // the kiosk asks for a blink before it punches
}

const num = (v, min, max, fallback) => {
  const n = Number(v)
  return v === '' || v == null || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n))
}

export function cleanBioSettings(input = {}) {
  const d = BIO_DEFAULTS
  let timeZone = String(input.timeZone || d.timeZone)
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    timeZone = d.timeZone
  }
  const seen = new Set()
  const shifts = (Array.isArray(input.shifts) ? input.shifts : []).slice(0, 20).map((s, i) => {
    let id = String(s?.id || '').replace(/[^\w-]/g, '').slice(0, 24) || crypto.randomBytes(4).toString('hex')
    if (seen.has(id)) id = crypto.randomBytes(4).toString('hex')
    seen.add(id)
    return {
      id,
      name: String(s?.name || '').trim().slice(0, 40) || `Shift ${i + 1}`,
      start: HHMM.test(s?.start) ? s.start : '09:00',
      end: HHMM.test(s?.end) ? s.end : '17:00',
      graceMinutes: num(s?.graceMinutes, 0, 240, 10),
      halfDayAfter: HHMM.test(s?.halfDayAfter) ? s.halfDayAfter : '', // blank = no late half day
      fullDayHours: num(s?.fullDayHours, 0, 24, 0), // 0 = no minimum hours
    }
  })
  if (!shifts.length) shifts.push({ ...d.shifts[0] })
  const locations = (Array.isArray(input.locations) ? input.locations : []).slice(0, 20).map((l, i) => ({
    name: String(l?.name || '').trim().slice(0, 60) || `Campus ${i + 1}`,
    lat: Number(l?.lat),
    lng: Number(l?.lng),
    radius: num(l?.radius, 20, 5000, 150),
  })).filter((l) => Number.isFinite(l.lat) && Number.isFinite(l.lng) && Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180 && !(l.lat === 0 && l.lng === 0))
  return {
    timeZone,
    shifts,
    weeklyOff: [...new Set((Array.isArray(input.weeklyOff) ? input.weeklyOff : d.weeklyOff).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))],
    latesPerHalfDay: num(input.latesPerHalfDay, 0, 31, 0),
    duplicateMinutes: num(input.duplicateMinutes, 0, 60, d.duplicateMinutes),
    studentMarksPresent: input.studentMarksPresent !== false,
    phonePunch: input.phonePunch !== false,
    phonesPerStaff: num(input.phonesPerStaff, 1, 3, 1),
    locations,
    faceThreshold: num(input.faceThreshold, 0.3, 0.7, d.faceThreshold),
    faceLiveness: input.faceLiveness !== false,
  }
}

export async function bioSettings() {
  const doc = await Setting.findOne({}, 'biometric').lean()
  return cleanBioSettings(doc?.biometric || {})
}

export const shiftFor = (staff, settings) => settings.shifts.find((s) => s.id === staff?.shift) || settings.shifts[0]

/* ── Time in the institute's zone (the server itself may run in UTC) ── */

const pad = (n) => String(n).padStart(2, '0')
const formats = new Map()
function partsIn(date, timeZone) {
  let f = formats.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    formats.set(timeZone, f)
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]))
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) }
}

// { date: 'YYYY-MM-DD', time: 'HH:MM:SS' } of an instant, on the institute's clock.
export function localStamp(at, timeZone) {
  const p = partsIn(at, timeZone)
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}` }
}

// The instant of a wall-clock date + time on the institute's clock.
export function zonedToDate(date, time, timeZone) {
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi, s = 0] = time.split(':').map(Number)
  const wanted = Date.UTC(y, mo - 1, d, h, mi, s)
  let t = wanted
  for (let i = 0; i < 2; i++) {
    const p = partsIn(new Date(t), timeZone)
    t += wanted - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s)
  }
  return new Date(t)
}

export const todayIn = (timeZone) => localStamp(new Date(), timeZone).date

// Minutes east of UTC (IST = 330).
export function tzOffsetMinutes(timeZone, at = new Date()) {
  const whole = new Date(Math.floor(at.getTime() / 1000) * 1000)
  const p = partsIn(whole, timeZone)
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - whole.getTime()) / 60000)
}

export const toMin = (hhmm) => {
  const [h, m, s = 0] = String(hhmm).split(':').map(Number)
  return h * 60 + m + s / 60
}

const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay()

export function monthDates(month) {
  const [y, m] = month.split('-').map(Number)
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: n }, (_, i) => `${month}-${pad(i + 1)}`)
}

/* ── A staff member's day ── */

const OUT_AFTER_MIN = 30 // a later punch counts as "out" only this long after the first one

export function dayFromPunches(times, shift) {
  const sorted = [...times].sort()
  const first = toMin(sorted[0])
  const last = toMin(sorted[sorted.length - 1])
  const hasOut = sorted.length > 1 && last - first >= OUT_AFTER_MIN
  const start = toMin(shift.start)
  const end = toMin(shift.end)
  const lateMinutes = first > start + shift.graceMinutes ? Math.round(first - start) : 0
  const earlyMinutes = hasOut && last < end ? Math.round(end - last) : 0
  const workedMinutes = hasOut ? Math.round(last - first) : null
  let status = 'P'
  if (shift.halfDayAfter && first > toMin(shift.halfDayAfter)) status = 'HD'
  else if (hasOut && shift.fullDayHours > 0 && workedMinutes < shift.fullDayHours * 60) status = 'HD'
  return {
    in: sorted[0].slice(0, 5),
    out: hasOut ? sorted[sorted.length - 1].slice(0, 5) : null,
    workedMinutes,
    lateMinutes,
    earlyMinutes,
    punches: sorted.length,
    status,
  }
}

// Recomputes one staff day from its punches. A status set by hand stays; the times update.
export async function recomputeStaffDay(staffId, date, settings) {
  const [staff, punches, existing] = await Promise.all([
    Staff.findById(staffId, 'shift').lean(),
    Punch.find({ staff: staffId, date }, 'time').lean(),
    StaffAttendance.findOne({ staff: staffId, date }).lean(),
  ])
  if (!punches.length) {
    if (!existing) return null
    if (!existing.manual) {
      await StaffAttendance.deleteOne({ _id: existing._id })
      return null
    }
    return StaffAttendance.findByIdAndUpdate(existing._id, { $set: { punches: 0, lateMinutes: 0, earlyMinutes: 0 }, $unset: { in: 1, out: 1, workedMinutes: 1 } }, { returnDocument: 'after' }).lean()
  }
  const day = dayFromPunches(punches.map((p) => p.time), shiftFor(staff, settings))
  const $set = { in: day.in, lateMinutes: day.lateMinutes, earlyMinutes: day.earlyMinutes, punches: day.punches }
  const $unset = {}
  if (day.out) $set.out = day.out
  else $unset.out = 1
  if (day.workedMinutes != null) $set.workedMinutes = day.workedMinutes
  else $unset.workedMinutes = 1
  if (!existing?.manual) $set.status = day.status
  try {
    return await StaffAttendance.findOneAndUpdate({ staff: staffId, date }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) }, { upsert: true, returnDocument: 'after' }).lean()
  } catch (error) {
    // Two punches of the same person at the same moment both tried to create the day.
    if (error.code !== 11000) throw error
    return StaffAttendance.findOneAndUpdate({ staff: staffId, date }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) }, { returnDocument: 'after' }).lean()
  }
}

/* ── Students ── */

// First punch of the day → present (also turns an early "absent" into present for a late
// arrival). After that the class teacher's register has the last word.
async function markStudent(student, date, firstTime, settings) {
  if (!settings.studentMarksPresent || student.status !== 'active' || !student.batch) return
  if (date > todayIn(settings.timeZone)) return
  const inTime = firstTime.slice(0, 5)
  const existing = await Attendance.findOne({ student: student._id, date }, 'status inTime').lean()
  if (!existing) {
    try {
      await Attendance.create({ student: student._id, batch: student.batch, date, status: 'P', source: 'biometric', inTime })
    } catch (error) {
      if (error.code !== 11000) throw error
    }
    return
  }
  if (existing.inTime && existing.inTime <= inTime) return
  const $set = { inTime }
  if (!existing.inTime && existing.status === 'A') Object.assign($set, { status: 'P', source: 'biometric' })
  await Attendance.updateOne({ _id: existing._id }, { $set })
}

/* ── Saving punches ── */

// rows: [{ person: { type: 'staff' | 'student', doc }, bioId, at?, date?, time?, source, device?, verify?, extra? }]
// Returns one result per row: { status: 'saved' | 'duplicate', punch?, previous? } plus
// the recomputed staff days (key `${staffId}|${date}`).
export async function savePunches(rows, settings) {
  settings ||= await bioSettings()
  const tz = settings.timeZone
  for (const r of rows) {
    if (!r.date || !r.time) Object.assign(r, localStamp(r.at, tz))
    if (!r.at) r.at = zonedToDate(r.date, r.time, tz)
  }
  const results = rows.map(() => ({ status: 'saved' }))
  const keyOf = (r) => (r.person ? `${r.person.type}:${r.person.doc._id}` : null)

  // Double scans: the same person again within a few minutes is ignored.
  const gap = settings.duplicateMinutes * 60_000
  const staffIds = [...new Set(rows.filter((r) => r.person?.type === 'staff').map((r) => String(r.person.doc._id)))]
  const studentIds = [...new Set(rows.filter((r) => r.person?.type === 'student').map((r) => String(r.person.doc._id)))]
  const dates = [...new Set(rows.map((r) => r.date))]
  const taken = new Map() // person → times already there
  if (staffIds.length || studentIds.length) {
    const existing = await Punch.find({
      $or: [...(staffIds.length ? [{ staff: { $in: staffIds } }] : []), ...(studentIds.length ? [{ student: { $in: studentIds } }] : [])],
      date: { $in: dates },
    }, 'staff student at time').lean()
    for (const p of existing) {
      const key = p.staff ? `staff:${p.staff}` : `student:${p.student}`
      if (!taken.has(key)) taken.set(key, [])
      taken.get(key).push({ at: p.at.getTime(), time: p.time })
    }
  }
  const order = rows.map((r, i) => i).sort((a, b) => rows[a].at - rows[b].at)
  const fresh = []
  for (const i of order) {
    const r = rows[i]
    const key = keyOf(r)
    if (key) {
      const list = taken.get(key) || []
      const near = list.find((t) => Math.abs(t.at - r.at.getTime()) < Math.max(gap, 1000))
      if (near) {
        results[i] = { status: 'duplicate', previous: near.time }
        continue
      }
      list.push({ at: r.at.getTime(), time: r.time })
      taken.set(key, list)
    }
    fresh.push(i)
  }

  const docs = fresh.map((i) => {
    const r = rows[i]
    return {
      ...(r.person ? { [r.person.type]: r.person.doc._id } : {}),
      bioId: r.bioId, at: r.at, date: r.date, time: r.time, source: r.source, device: r.device, verify: r.verify, ...(r.extra || {}),
    }
  })
  let failed = new Set()
  if (docs.length) {
    try {
      const saved = await Punch.insertMany(docs, { ordered: false })
      saved.forEach((doc, n) => { results[fresh[n]].punch = doc })
    } catch (error) {
      // The machine sent a punch it had sent before (same machine, ID and second).
      // (The driver reports a single error as an object, several as an array.)
      const writeErrors = [].concat(error.writeErrors || [])
      if (!writeErrors.length || writeErrors.some((e) => (e.code ?? e.err?.code) !== 11000)) throw error
      failed = new Set(writeErrors.map((e) => e.index ?? e.err?.index))
      for (const n of failed) results[fresh[n]] = { status: 'duplicate' }
    }
  }

  // Affected staff days and students' first punches.
  const days = new Map()
  const staffDays = new Set()
  const studentDays = new Map()
  fresh.forEach((i, n) => {
    if (failed.has(n)) return
    const r = rows[i]
    if (r.person?.type === 'staff') staffDays.add(`${r.person.doc._id}|${r.date}`)
    if (r.person?.type === 'student') studentDays.set(`${r.person.doc._id}|${r.date}`, r.person.doc)
  })
  for (const key of staffDays) {
    const [id, date] = key.split('|')
    days.set(key, await recomputeStaffDay(id, date, settings))
  }
  for (const [key, student] of studentDays) {
    const date = key.split('|')[1]
    const first = await Punch.findOne({ student: student._id, date }, 'time').sort({ time: 1 }).lean()
    if (first) await markStudent(student, date, first.time, settings)
  }
  return { results, days }
}

// One punch (face kiosk, phone, manual entry). Returns the result plus the person's punch
// count today, so the screen can say "In" or "Out".
export async function recordPunch(row, settings) {
  settings ||= await bioSettings()
  const { results, days } = await savePunches([row], settings)
  const result = results[0]
  const who = { [row.person.type]: row.person.doc._id }
  const count = await Punch.countDocuments({ ...who, date: row.date })
  const day = row.person.type === 'staff' ? days.get(`${row.person.doc._id}|${row.date}`) || await StaffAttendance.findOne({ ...who, date: row.date }).lean() : null
  return { ...result, date: row.date, time: row.time, count, day }
}

// Machine user ID → staff member or student.
export async function peopleByBioIds(ids) {
  const list = [...new Set(ids.filter(Boolean))]
  if (!list.length) return new Map()
  const [staff, students] = await Promise.all([
    Staff.find({ bioId: { $in: list } }, 'name bioId shift status wings').lean(),
    Student.find({ bioId: { $in: list } }, 'name bioId batch status').lean(),
  ])
  const map = new Map()
  for (const s of staff) map.set(s.bioId, { type: 'staff', doc: s })
  for (const s of students) if (!map.has(s.bioId)) map.set(s.bioId, { type: 'student', doc: s })
  return map
}

// Machine IDs must be unique across staff and students.
export async function bioIdTaken(bioId, except) {
  const [staff, student] = await Promise.all([
    Staff.findOne({ bioId, ...(except?.type === 'staff' ? { _id: { $ne: except.id } } : {}) }, 'name').lean(),
    Student.findOne({ bioId, ...(except?.type === 'student' ? { _id: { $ne: except.id } } : {}) }, 'name').lean(),
  ])
  return staff?.name || student?.name || null
}

// Punches that arrived before their machine ID was linked to anyone now count for them.
export async function claimPunches(bioId, person, settings) {
  const punches = await Punch.find({ bioId, staff: null, student: null }, 'date').lean()
  if (!punches.length) return 0
  await Punch.updateMany({ _id: { $in: punches.map((p) => p._id) } }, { $set: { [person.type]: person.doc._id } })
  for (const date of [...new Set(punches.map((p) => p.date))].sort()) {
    if (person.type === 'staff') await recomputeStaffDay(person.doc._id, date, settings)
    else {
      const first = await Punch.findOne({ student: person.doc._id, date }, 'time').sort({ time: 1 }).lean()
      if (first) await markStudent(person.doc, date, first.time, settings)
    }
  }
  return punches.length
}

/* ── Month register (staff) ── */

// Staff who use biometric attendance at all: a machine ID, an enrolled face, a phone, or
// some attendance this month. Only they are counted absent on days without a punch.
async function trackedStaff(ids, records) {
  const [withId, faces, phones] = await Promise.all([
    Staff.find({ _id: { $in: ids }, bioId: { $type: 'string' } }, '_id').lean(),
    FaceProfile.find({ staff: { $in: ids } }, 'staff').lean(),
    PhoneCredential.find({ staff: { $in: ids } }, 'staff').lean(),
  ])
  return new Set([...withId.map((s) => String(s._id)), ...faces.map((f) => String(f.staff)), ...phones.map((p) => String(p.staff)), ...records.map((r) => String(r.staff))])
}

// codes: P present, HD half day, A absent, L leave, H holiday, WO weekly off, '' not counted.
export async function staffMonth(staffList, month, settings) {
  settings ||= await bioSettings()
  const dates = monthDates(month)
  const first = dates[0]
  const last = dates[dates.length - 1]
  const now = localStamp(new Date(), settings.timeZone)
  const ids = staffList.map((s) => s._id)
  const [records, events] = await Promise.all([
    StaffAttendance.find({ staff: { $in: ids }, date: { $gte: first, $lte: last } }).lean(),
    CalendarEvent.find({ type: 'holiday', audience: { $in: ['all', 'staff'] }, batch: null, start: { $lte: last } }, 'start end wing title').lean(),
  ])
  const tracked = await trackedStaff(ids, records)
  const holidays = events.filter((e) => (e.end || e.start) >= first)
  const recs = {}
  for (const r of records) (recs[String(r.staff)] ||= {})[r.date] = r

  const rows = staffList.map((staff) => {
    const id = String(staff._id)
    const shift = shiftFor(staff, settings)
    const mine = recs[id] || {}
    const offDays = new Set()
    for (const e of holidays) {
      if (e.wing && !(staff.wings || []).includes(e.wing)) continue
      for (const d of dates) if (d >= e.start && d <= (e.end || e.start)) offDays.add(d)
    }
    const days = {}
    const totals = { P: 0, HD: 0, A: 0, L: 0, H: 0, WO: 0, late: 0, lateMinutes: 0, workingDays: 0 }
    for (const date of dates) {
      const r = mine[date]
      const off = offDays.has(date) ? 'H' : settings.weeklyOff.includes(weekdayOf(date)) ? 'WO' : null
      if (!off) totals.workingDays++
      // Not joined yet, not tracked, or today before the shift ends: nothing to count.
      let code
      if (r) code = r.status
      else if (staff.joiningDate && date < staff.joiningDate) code = ''
      else if (off) code = off
      else if (date > now.date || !tracked.has(id)) code = ''
      else if (date === now.date && toMin(now.time) < toMin(shift.end)) code = ''
      else code = 'A'
      if (code && totals[code] !== undefined) totals[code]++
      if (r?.lateMinutes > 0 && (r.status === 'P' || r.status === 'HD')) {
        totals.late++
        totals.lateMinutes += r.lateMinutes
      }
      days[date] = r ? { code, in: r.in, out: r.out, late: r.lateMinutes || 0, manual: r.manual } : { code }
    }
    const latePenalty = settings.latesPerHalfDay > 0 ? Math.floor(totals.late / settings.latesPerHalfDay) * 0.5 : 0
    const lop = totals.A + totals.HD * 0.5 + latePenalty
    return { staff, tracked: tracked.has(id), days, totals: { ...totals, latePenalty, lop } }
  })
  return { month, dates, today: now.date, rows }
}

/* ── Face matching (server side, so the templates never leave the server) ── */

const faceCache = new Map()
const cacheKey = () => currentTenant()?.code || 'main'
export const forgetFaces = () => faceCache.delete(cacheKey())

async function faceIndex() {
  const hit = faceCache.get(cacheKey())
  if (hit && hit.until > Date.now()) return hit.people
  const profiles = await FaceProfile.find({}, 'staff student descriptors').lean()
  const [staff, students] = await Promise.all([
    Staff.find({ _id: { $in: profiles.filter((p) => p.staff).map((p) => p.staff) }, status: 'active' }, 'name shift wings bioId').lean(),
    Student.find({ _id: { $in: profiles.filter((p) => p.student).map((p) => p.student) }, status: 'active' }, 'name batch status admissionNo bioId').lean(),
  ])
  const staffOf = new Map(staff.map((s) => [String(s._id), s]))
  const studentOf = new Map(students.map((s) => [String(s._id), s]))
  const people = []
  for (const p of profiles) {
    const doc = p.staff ? staffOf.get(String(p.staff)) : studentOf.get(String(p.student))
    if (!doc) continue
    people.push({ type: p.staff ? 'staff' : 'student', doc, vecs: p.descriptors.filter((d) => d?.length === 128).map((d) => Float32Array.from(d)) })
  }
  if (faceCache.size > 500) faceCache.clear()
  faceCache.set(cacheKey(), { people, until: Date.now() + 5 * 60_000 })
  return people
}

function distance(a, b) {
  let sum = 0
  for (let i = 0; i < 128; i++) {
    const d = a[i] - b[i]
    sum += d * d
  }
  return Math.sqrt(sum)
}

export function validDescriptor(d) {
  return Array.isArray(d) && d.length === 128 && d.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 10)
}

// Closest enrolled person. Rejected when nobody is close enough, or when two people are
// almost equally close (look-alikes, siblings): better ask again than punch the wrong one.
export async function matchFace(descriptor, threshold, { except } = {}) {
  const people = await faceIndex()
  let best = null
  let second = Infinity
  for (const p of people) {
    if (except && p.type === except.type && String(p.doc._id) === String(except.id)) continue
    let d = Infinity
    for (const v of p.vecs) d = Math.min(d, distance(v, descriptor))
    if (!best || d < best.distance) {
      if (best) second = Math.min(second, best.distance)
      best = { person: p, distance: d }
    } else {
      second = Math.min(second, d)
    }
  }
  if (!best || best.distance > threshold) return { person: null, distance: best?.distance ?? null }
  if (second <= threshold + 0.05 && second - best.distance < 0.05) return { person: null, ambiguous: true, nearest: best.person, distance: best.distance }
  return { person: best.person, distance: best.distance }
}

/* ── Phone punches: campus geofence ── */

export function distanceM(a, b) {
  const rad = (x) => (x * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

// { ok, distance, place, message }. No locations set = punches count from anywhere.
export function checkGeofence(settings, staff, pos) {
  const hasPos = pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lng)
  const nearest = hasPos && settings.locations.length
    ? settings.locations.map((l) => ({ ...l, distance: Math.round(distanceM(l, pos)) })).sort((a, b) => a.distance - b.distance)[0]
    : null
  if (staff.punchAnywhere || !settings.locations.length) return { ok: true, distance: nearest?.distance, place: nearest?.name }
  if (!hasPos) return { ok: false, message: 'Your location is needed to punch. Allow location for this site and try again.' }
  const accuracy = Number(pos.accuracy) || 0
  if (accuracy > 500) return { ok: false, message: `Your GPS location is too rough (±${Math.round(accuracy)} m). Step outside or near a window and try again.` }
  if (nearest.distance <= nearest.radius + Math.min(accuracy, 100)) return { ok: true, distance: nearest.distance, place: nearest.name }
  const km = nearest.distance >= 1000 ? `${(nearest.distance / 1000).toFixed(1)} km` : `${nearest.distance} m`
  return { ok: false, distance: nearest.distance, message: `You are ${km} from ${nearest.name}. Phone punches only work inside the campus (within ${nearest.radius} m).` }
}
