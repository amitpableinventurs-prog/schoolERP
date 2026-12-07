import bcrypt from 'bcryptjs'
import { Attendance, Batch, Course, CourseProgress, Exam, FeeInstallment, GradeScale, Mark, Payment, Setting, Staff, Student, TimetableSlot, User } from './models.js'
import { getSettings } from './insights.js'
import { config } from './config.js'
import { addDays, escapeRegex, grade, ymd } from './util.js'
import { seriesTag } from './desktop.js'

export const DEFAULT_STUDENT_PASSWORD = 'student123'
export const DEFAULT_PARENT_PASSWORD = 'parent123'

// Splits the batch fee into equal installments, one every `gapDays` from `startDate`.
export async function createFeePlan(student, { startDate = ymd(), gapDays, replace = false } = {}) {
  const batch = await Batch.findById(student.batch).lean()
  if (!batch || !batch.fee) return []
  if (replace) await FeeInstallment.deleteMany({ student: student._id, paid: 0 })
  else if (await FeeInstallment.exists({ student: student._id })) return []
  const count = Math.max(1, batch.installments || 1)
  const gap = gapDays || Math.round(360 / count)
  const base = Math.floor(batch.fee / count)
  const docs = []
  for (let i = 0; i < count; i++) {
    docs.push({
      student: student._id,
      batch: batch._id,
      title: count === 1 ? 'Full fee' : `Installment ${i + 1} of ${count}`,
      // The last installment absorbs the rounding difference.
      amount: i === count - 1 ? batch.fee - base * (count - 1) : base,
      dueDate: addDays(startDate, i * gap),
    })
  }
  return FeeInstallment.insertMany(docs)
}

export async function nextReceiptNo() {
  // The desktop app adds its device code (RCP-2026-D2-00001) so offline receipts never clash.
  const prefix = `RCP-${ymd().slice(0, 4)}-${seriesTag()}`
  const last = await Payment.findOne({ receiptNo: { $regex: `^${escapeRegex(prefix)}\\d+$` } }).sort({ receiptNo: -1 }).lean()
  const n = last ? Number(last.receiptNo.slice(prefix.length)) + 1 : 1
  return `${prefix}${String(n).padStart(5, '0')}`
}

// Records a payment and spreads it over the student's oldest unpaid installments
// (or onto one installment when given).
export async function recordPayment({ student, installment, amount, mode, paidOn, reference, note, collectedBy }) {
  let remaining = Number(amount)
  const targets = installment
    ? await FeeInstallment.find({ _id: installment, student })
    : await FeeInstallment.find({ student }).sort({ dueDate: 1 })
  for (const inst of targets) {
    if (remaining <= 0) break
    const balance = inst.amount - (inst.discount || 0) - (inst.paid || 0)
    if (balance <= 0) continue
    const apply = Math.min(balance, remaining)
    inst.paid = (inst.paid || 0) + apply
    remaining -= apply
    await inst.save()
  }
  return Payment.create({
    student, installment: installment || targets.find((t) => t.paid > 0)?._id, amount, mode,
    paidOn: paidOn || ymd(), reference, note, collectedBy, receiptNo: await nextReceiptNo(),
  })
}

/* ── Grading ── */

export const DEFAULT_GRADE_SCALES = [
  {
    name: 'CBSE 9-point (school)', appliesTo: ['school'], passPercent: 33,
    bands: [
      { min: 91, grade: 'A1', point: 10, remark: 'Outstanding' }, { min: 81, grade: 'A2', point: 9, remark: 'Excellent' },
      { min: 71, grade: 'B1', point: 8, remark: 'Very good' }, { min: 61, grade: 'B2', point: 7, remark: 'Good' },
      { min: 51, grade: 'C1', point: 6, remark: 'Above average' }, { min: 41, grade: 'C2', point: 5, remark: 'Average' },
      { min: 33, grade: 'D', point: 4, remark: 'Pass' }, { min: 0, grade: 'E', point: 0, remark: 'Needs improvement' },
    ],
  },
  {
    name: 'UGC 10-point (college)', appliesTo: ['college'], passPercent: 40,
    bands: [
      { min: 90, grade: 'O', point: 10, remark: 'Outstanding' }, { min: 80, grade: 'A+', point: 9, remark: 'Excellent' },
      { min: 70, grade: 'A', point: 8, remark: 'Very good' }, { min: 60, grade: 'B+', point: 7, remark: 'Good' },
      { min: 50, grade: 'B', point: 6, remark: 'Above average' }, { min: 45, grade: 'C', point: 5, remark: 'Average' },
      { min: 40, grade: 'P', point: 4, remark: 'Pass' }, { min: 0, grade: 'F', point: 0, remark: 'Fail' },
    ],
  },
  {
    name: 'Percentage grades (coaching)', appliesTo: ['coaching'], passPercent: 35,
    bands: [
      { min: 90, grade: 'A+', point: 10 }, { min: 80, grade: 'A', point: 9 }, { min: 70, grade: 'B+', point: 8 }, { min: 60, grade: 'B', point: 7 },
      { min: 50, grade: 'C', point: 6 }, { min: 35, grade: 'D', point: 5 }, { min: 0, grade: 'F', point: 0 },
    ],
  },
]

export async function ensureGradeScales() {
  if (!(await GradeScale.exists({}))) await GradeScale.insertMany(DEFAULT_GRADE_SCALES)
}

// One-time: exams graded before grade scales existed get scale grades, GPA and pass/fail;
// "results-pending" re-grades once more so part-entered results become "pending".
export async function regradeOldExams() {
  const settings = await getSettings()
  if (settings.migrations?.includes('results-pending')) return
  await ensureGradeScales()
  for (const exam of await Exam.find({}, '_id').lean()) await recomputeExam(exam._id)
  await Setting.updateOne({}, { $addToSet: { migrations: { $each: ['grade-scales', 'results-pending'] } } })
}

// The exam's own scale, else the default scale of its wing, else the built-in grades.
export async function scaleForExam(exam) {
  if (exam.gradeScale) {
    const own = await GradeScale.findById(exam.gradeScale._id || exam.gradeScale).lean()
    if (own) return own
  }
  await ensureGradeScales()
  const type = exam.batch?.type || (await Batch.findById(exam.batch, 'type').lean())?.type
  const scale = await GradeScale.findOne({ appliesTo: type }).sort({ createdAt: 1 }).lean()
  if (scale) return scale
  const settings = await getSettings()
  return { name: 'Default', passPercent: settings.passPercent ?? 35, bands: [] }
}

export function gradeBand(percent, scale) {
  if (percent == null) return null
  const bands = [...(scale?.bands || [])].sort((a, b) => b.min - a.min)
  return bands.find((b) => percent >= b.min) || (bands.length ? bands[bands.length - 1] : { grade: grade(percent) })
}

// Pass mark of one paper: its own, else the scale's pass % of its maximum.
export const passMarkOf = (subject, scale) => subject.passMarks ?? Math.ceil((subject.maxMarks * (scale?.passPercent ?? 35)) / 100)

// Recalculates totals, percentages, grades, pass/fail and ranks for every student in an exam.
// An absent paper counts as zero towards the total and fails that paper. A student whose
// marks are only partly entered is "pending": no grade, result or rank yet, so a part
// score (e.g. 48/50 in the only paper entered) is never ranked above complete ones.
export async function recomputeExam(examId) {
  const exam = await Exam.findById(examId).lean()
  const scale = await scaleForExam(exam)
  const marks = await Mark.find({ exam: examId })
  const bySubject = Object.fromEntries(exam.subjects.map((s) => [s.name, s]))
  for (const m of marks) {
    const scored = m.scores.filter((s) => (s.marks != null || s.absent) && bySubject[s.subject])
    m.total = scored.reduce((sum, s) => sum + (s.absent ? 0 : Number(s.marks)), 0)
    m.max = scored.reduce((sum, s) => sum + bySubject[s.subject].maxMarks, 0)
    m.percent = m.max ? Math.round((m.total / m.max) * 1000) / 10 : null
    m.pendingIn = scored.length ? exam.subjects.filter((s) => !scored.some((x) => x.subject === s.name)).map((s) => s.name) : []
    const pending = m.pendingIn.length > 0
    const band = pending ? null : gradeBand(m.percent, scale)
    m.grade = band?.grade ?? null
    m.gpa = band?.point ?? null
    m.failedIn = scored.filter((s) => s.absent || Number(s.marks) < passMarkOf(bySubject[s.subject], scale)).map((s) => s.subject)
    const allAbsent = scored.length > 0 && scored.every((s) => s.absent)
    m.result = !scored.length ? undefined : pending ? 'pending' : allAbsent ? 'absent' : m.failedIn.length || m.percent < scale.passPercent ? 'fail' : 'pass'
    m.rank = undefined
  }
  const ranked = [...marks].filter((m) => m.percent != null && m.result !== 'pending').sort((a, b) => b.percent - a.percent)
  ranked.forEach((m, i) => {
    // Equal percentages share a rank.
    m.rank = i > 0 && ranked[i - 1].percent === m.percent ? ranked[i - 1].rank : i + 1
  })
  await Promise.all(marks.map((m) => m.save()))
  return marks
}

export async function createStudentLogin(student, password = DEFAULT_STUDENT_PASSWORD) {
  const loginId = student.admissionNo.toLowerCase()
  if (await User.exists({ loginId })) return null
  return User.create({ name: student.name, loginId, passwordHash: await bcrypt.hash(password, 10), role: 'student', student: student._id })
}

export async function nextAdmissionNo(type) {
  const settings = await getSettings()
  const prefix = { school: 'SCH', college: 'CLG', coaching: 'COA' }[type] || 'STU'
  const year = (settings.academicYear || ymd().slice(0, 4)).slice(2, 4)
  const base = `${prefix}${year}${seriesTag()}`
  const last = await Student.findOne({ admissionNo: new RegExp(`^${escapeRegex(base)}\\d+$`) }).sort({ admissionNo: -1 }).lean()
  const n = last ? Number(last.admissionNo.slice(base.length)) + 1 : 1
  return `${base}${String(n).padStart(4, '0')}`
}

/* ── Parent logins ── */

// A parent logs in with the guardian mobile number (last 10 digits).
export function parentLoginId(phone) {
  const digits = String(phone || '').replace(/\D/g, '')
  return digits.length >= 10 ? digits.slice(-10) : null
}

// Links the student to the parent account for their guardian phone, creating it when needed.
// Siblings with the same guardian phone share one account.
// Unlinks a student from parent logins (all, or all but `keepLoginId`). A parent login
// left with no children is removed, so an old guardian number cannot still sign in.
export async function unlinkParents(studentId, keepLoginId) {
  const filter = { role: 'parent', children: studentId, ...(keepLoginId !== undefined && { loginId: { $ne: keepLoginId } }) }
  const ids = await User.distinct('_id', filter)
  if (!ids.length) return
  await User.updateMany({ _id: { $in: ids } }, { $pull: { children: studentId } })
  await User.deleteMany({ _id: { $in: ids }, role: 'parent', children: { $size: 0 } })
}

export async function syncParentLogin(student, passwordHash) {
  const loginId = parentLoginId(student.guardianPhone)
  await unlinkParents(student._id, loginId)
  if (!loginId) return null
  const existing = await User.findOne({ loginId })
  if (existing) {
    // Never attach children to a staff or student account that happens to use the same ID.
    if (existing.role !== 'parent') return null
    if (!existing.children.some((c) => String(c) === String(student._id))) {
      existing.children.push(student._id)
      await existing.save()
    }
    return existing
  }
  return User.create({
    name: student.guardianName || `Parent of ${student.name}`,
    loginId,
    role: 'parent',
    children: [student._id],
    passwordHash: passwordHash || (await bcrypt.hash(DEFAULT_PARENT_PASSWORD, 10)),
  })
}

// Startup migration: every student with a guardian phone gets a parent login.
export async function ensureParentLogins() {
  const linked = await User.distinct('children', { role: 'parent' })
  const students = await Student.find({ _id: { $nin: linked }, guardianPhone: { $nin: [null, ''] } })
  if (!students.length) return 0
  const hash = await bcrypt.hash(DEFAULT_PARENT_PASSWORD, 10)
  let count = 0
  for (const s of students) if (await syncParentLogin(s, hash)) count++
  if (count) console.log(`[db] Linked ${count} student${count === 1 ? '' : 's'} to parent logins`)
  return count
}

/* ── LMS ── */

export const lessonIds = (course) => course.modules.flatMap((m) => m.lessons.map((l) => String(l._id)))

// Share of the course's current lessons the student has completed.
export function progressOf(course, progress) {
  const ids = lessonIds(course)
  const done = new Set((progress?.completed || []).map((c) => String(c.lesson)))
  const completed = ids.filter((id) => done.has(id)).length
  const quizzes = (progress?.completed || []).filter((c) => c.total && done.has(String(c.lesson)) && ids.includes(String(c.lesson)))
  return {
    total: ids.length,
    completed,
    pct: ids.length ? Math.round((completed / ids.length) * 100) : 0,
    quizPct: quizzes.length ? Math.round((quizzes.reduce((a, q) => a + Math.max(0, q.score) / q.total, 0) / quizzes.length) * 100) : null,
    nextLesson: ids.find((id) => !done.has(id)) || null,
    lastAt: progress?.lastAt || null,
  }
}

// Published courses for a batch with the student's progress in each.
export async function coursesForStudent(student) {
  const batchId = student.batch?._id || student.batch
  const courses = await Course.find({ batches: batchId, status: 'published' }).sort({ updatedAt: -1 }).lean()
  const progress = await CourseProgress.find({ student: student._id, course: { $in: courses.map((c) => c._id) } }).lean()
  const byCourse = Object.fromEntries(progress.map((p) => [String(p.course), p]))
  return courses.map((c) => {
    const p = progressOf(c, byCourse[String(c._id)])
    const next = p.nextLesson && c.modules.flatMap((m) => m.lessons).find((l) => String(l._id) === p.nextLesson)
    return {
      _id: c._id, title: c.title, subject: c.subject, description: c.description, teacherName: c.teacherName,
      modules: c.modules.length, ...p, nextLessonTitle: next?.title || null,
    }
  })
}

/* ── Leave ── */

// Every date in the range except Sundays.
export function leaveDates(from, to) {
  const dates = []
  for (let d = from; d <= to && dates.length < 62; d = addDays(d, 1)) {
    if (new Date(`${d}T00:00:00`).getDay() !== 0) dates.push(d)
  }
  return dates
}

// An approved leave marks the student "L" for those days, except days already marked present.
export async function applyLeaveToAttendance(leave) {
  const student = await Student.findById(leave.student, 'batch').lean()
  if (!student) return 0
  const dates = leaveDates(leave.from, leave.to)
  const present = new Set((await Attendance.find({ student: student._id, date: { $in: dates }, status: 'P' }, 'date').lean()).map((a) => a.date))
  const ops = dates.filter((d) => !present.has(d)).map((date) => ({
    updateOne: { filter: { student: student._id, date }, update: { $set: { status: 'L', batch: student.batch } }, upsert: true },
  }))
  if (ops.length) await Attendance.bulkWrite(ops)
  return ops.length
}

/* ── Super admin & wings ── */

// The institute needs exactly one super admin: the .env admin (or the oldest admin) is promoted.
export async function ensureSuperAdmin() {
  if (await User.exists({ role: 'superadmin' })) return
  const user = (await User.findOne({ loginId: config.auth.initialAdmin.email.toLowerCase(), role: 'admin' }))
    || (await User.findOne({ role: 'admin' }).sort({ createdAt: 1 }))
  if (!user) return
  user.role = 'superadmin'
  user.wings = undefined
  await user.save()
  console.log(`[db] ${user.loginId} is now the super admin`)
}

// One-time: give existing staff the wings of the batches they teach or class-teach.
// Staff who teach nowhere (principal, office) stay institute-wide.
export async function ensureStaffWings() {
  const settings = await getSettings()
  if (settings.migrations?.includes('staff-wings')) return
  const batches = await Batch.find({}, 'type classTeacher').lean()
  const typeOf = Object.fromEntries(batches.map((b) => [String(b._id), b.type]))
  const wings = new Map()
  const add = (staffId, type) => {
    if (!staffId || !type) return
    const key = String(staffId)
    wings.set(key, new Set([...(wings.get(key) || []), type]))
  }
  for (const b of batches) add(b.classTeacher, b.type)
  for (const slot of await TimetableSlot.find({}, 'teacher batch').lean()) add(slot.teacher, typeOf[String(slot.batch)])
  for (const [id, set] of wings) await Staff.updateOne({ _id: id, wings: { $exists: false } }, { wings: [...set].sort() })
  await Setting.updateOne({}, { $addToSet: { migrations: 'staff-wings' } })
  if (wings.size) console.log(`[db] Set wings for ${wings.size} staff members from their timetable`)
}
