// More demo data for every section: date sheets, academic calendar, library,
// transport, payroll, finance, biometric attendance, notices, doubts, enquiries,
// study material, online tests, leave applications, staff attendance + payslips back
// to April (admin logins are linked to staff records), fee payments, results,
// homework and complete student profiles.
// Mostly adds. It also changes: the demo exams' dates, finished exams with marks
// (published), empty student profile fields (filled), and records left by the
// end-to-end test run (renamed). Each section runs once per database (marked in
// settings.migrations); catchUpDemo() runs every time and fills student attendance,
// staff punches and today's bus GPS runs up to today, so the demo never goes stale.
// `npm run seed:more` runs it on an existing database; a fresh `npm run seed` includes it.
import crypto from 'node:crypto'
import mongoose from 'mongoose'
import { fileURLToPath } from 'node:url'
import {
  Assignment, Attempt, Attendance, Batch, BiometricDevice, Book, BookIssue, CalendarEvent, Doubt, Exam, FeeInstallment, FinanceEntry, Lead, LeaveRequest,
  Mark, Material, Notice, Payment, Payslip, SalaryAdvance, SalaryStructure, Setting, Staff, Student, Test, TransportAssignment,
  TransportAttendance, TransportInvoice, TransportRequest, TransportRoute, User, Vehicle, Punch, StaffAttendance, Submission, VehicleLocation, VehiclePing, Seminar,
} from './models.js'
import { applyLeaveToAttendance, recomputeExam, recordPayment } from './services.js'
import { computeSlip } from './routes/payroll.js'
import { bioSettings, savePunches } from './biometric.js'
import { addDays, ymd } from './util.js'
import { config } from './config.js'

let seedState = 2027
const rand = () => ((seedState = (seedState * 1664525 + 1013904223) % 4294967296) / 4294967296)
const pickOne = (list) => list[Math.floor(rand() * list.length)]
const between = (min, max) => Math.round(min + rand() * (max - min))
const phone = () => `9${between(100000000, 999999999)}`
const isSunday = (day) => new Date(`${day}T00:00:00`).getDay() === 0
const monthOf = (day, back = 0) => {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00`)
  d.setMonth(d.getMonth() - back)
  return ymd(d).slice(0, 7)
}
const pad = (n) => String(n).padStart(2, '0')
const addMinutes = (time, minutes) => {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + minutes
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
}
// The last `n` working days (Mon-Sat) before `day`, oldest first.
function workdaysBefore(day, n) {
  const out = []
  for (let d = addDays(day, -1); out.length < n; d = addDays(d, -1)) if (!isSunday(d)) out.unshift(d)
  return out
}

async function once(key, fn) {
  const settings = await Setting.findOne({}, 'migrations').lean()
  if (settings?.migrations?.includes(`demo:${key}`)) return false
  const added = await fn()
  await Setting.updateOne({}, { $addToSet: { migrations: `demo:${key}` } })
  if (added) console.log(`[seed-more] ${key}: ${added}`)
  return true
}

/* ── Academic calendar ── */

async function seedCalendar(today) {
  const settings = await Setting.findOne({}, 'academicYear').lean()
  const y = Number(String(settings?.academicYear || today.slice(0, 4)).slice(0, 4)) || Number(today.slice(0, 4))
  const n = y + 1
  const school = await Batch.findOne({ type: 'school' }, 'name').sort({ name: 1 }).lean()
  const events = [
    ['Independence Day', 'holiday', `${y}-08-15`, null, 'Flag hoisting at 8 AM, then a holiday.'],
    ['Janmashtami', 'holiday', `${y}-09-04`],
    ["Teachers' Day celebration", 'event', `${y}-09-05`, null, 'Students host the assembly and cultural programme.'],
    ['Gandhi Jayanti', 'holiday', `${y}-10-02`],
    ['Dussehra break', 'holiday', `${y}-10-19`, `${y}-10-21`],
    ['Diwali holidays', 'holiday', `${y}-11-06`, `${y}-11-11`, 'Campus closed. Coaching batches have online doubt sessions.'],
    ["Children's Day fun fair", 'activity', `${y}-11-14`, null, 'Games, food stalls and a talent show.'],
    ['Guru Nanak Jayanti', 'holiday', `${y}-11-24`],
    ['Inter-house Science Exhibition', 'event', `${y}-11-28`, null, 'Projects from Class 6 to 12. Parents are welcome from 11 AM.'],
    ['Annual Sports Day', 'event', `${y}-12-12`, null, 'Track events in the morning, prize distribution at 3 PM.', 'school'],
    ['Parent-Teacher Meeting (Half Yearly results)', 'ptm', addDays(today, 24), null, 'Collect the report card and meet the class teacher, 10 AM - 1 PM.', 'school'],
    ['Christmas', 'holiday', `${y}-12-25`],
    ['Winter break', 'holiday', `${y}-12-26`, `${n}-01-01`, 'Classes resume on 2 January.', 'school'],
    ['Industrial visit: Infosys Jaipur', 'activity', addDays(today, 9), null, 'BCA Year 2 and B.Sc CS. Bus leaves at 8:30 AM.', 'college'],
    ['Makar Sankranti', 'holiday', `${n}-01-14`],
    ['Republic Day', 'holiday', `${n}-01-26`, null, 'Flag hoisting and march past at 8 AM.'],
    ['Annual Function "Utsav"', 'event', `${n}-02-07`, null, 'Dance, drama and music. Chief guest: District Collector.'],
    ['Board practical exams', 'exam', `${n}-02-02`, `${n}-02-14`, 'Class 10 and 12 practicals as per the CBSE schedule.', 'school'],
    ['Holi', 'holiday', `${n}-03-04`],
    ['JEE Main (Session 2)', 'exam', `${n}-04-02`, `${n}-04-09`, 'No regular classes for JEE batches this week.', 'coaching'],
    ['Summer vacation', 'holiday', `${n}-05-15`, `${n}-06-30`, null, 'school'],
    ['Staff training: new assessment pattern', 'event', addDays(today, 6), null, 'All teachers, 2:30 PM in the conference room.', null, 'staff'],
  ]
  const docs = events.map(([title, type, start, end, description, wing, audience]) => ({ title, type, start, end: end || undefined, description: description || undefined, wing: wing || undefined, audience: audience || 'all', createdBy: 'Admin' }))
  if (school) docs.push({ title: `${school.name}: Science model submission`, type: 'other', start: addDays(today, 11), audience: 'students', batch: school._id, createdBy: 'Admin' })
  await CalendarEvent.insertMany(docs)
  return `${docs.length} events and holidays`
}

/* ── Exam date sheets ── */

// Coaching batches go by name too (a JEE / NEET batch may be filed under another wing).
const kindOf = (batch) => (/\b(jee|neet|spoken|coaching)\b/i.test(`${batch.name} ${batch.program || ''}`) ? 'coaching' : batch.type)
const startFor = (batch) => ({ school: '09:30', college: '10:30', coaching: '16:00' }[kindOf(batch)] || '10:00')
const minutesFor = (maxMarks) => (maxMarks <= 30 ? 60 : maxMarks <= 50 ? 120 : 180)

async function seedDateSheets(today) {
  const holidays = await CalendarEvent.find({ type: 'holiday' }, 'start end wing batch').lean()
  const off = (day, batch) => isSunday(day) || holidays.some((h) => h.start <= day && (h.end || h.start) >= day && (!h.wing || h.wing === batch.type) && (!h.batch || String(h.batch) === String(batch._id)))
  const nextFree = (day, batch) => {
    let d = day
    while (off(d, batch)) d = addDays(d, 1)
    return d
  }
  let dated = 0
  // Demo exams created without paper dates: one paper a day from the exam date.
  const exams = await Exam.find().populate('batch', 'name type room program').lean()
  for (const exam of exams) {
    if (!exam.batch || !exam.date || exam.subjects.some((s) => s.date)) continue
    let day = exam.date
    const subjects = exam.subjects.map((s) => {
      day = nextFree(day, exam.batch)
      const start = startFor(exam.batch)
      const paper = { ...s, date: day, start, end: addMinutes(start, minutesFor(s.maxMarks)), room: s.room || exam.batch.room }
      day = addDays(day, 1)
      return paper
    })
    await Exam.updateOne({ _id: exam._id }, { subjects, date: subjects[0]?.date })
    dated++
  }

  // An upcoming exam for every class, so the date sheet and admit cards have something ahead.
  const batches = await Batch.find({ status: 'active' }).sort({ name: 1 }).lean()
  const teachers = await Staff.find({ status: 'active', subjects: { $ne: [] } }, '_id').sort({ name: 1 }).lean()
  let first = addDays(today, 10)
  while (new Date(`${first}T00:00:00`).getDay() !== 1) first = addDays(first, 1) // a Monday
  let created = 0
  const onDuty = new Map() // date → invigilators already given a paper that day
  const invigilatorFor = (day, k) => {
    const busy = onDuty.get(day) || new Set()
    const free = teachers.filter((t) => !busy.has(String(t._id)))
    const pick = free.length ? free[k % free.length] : null
    if (pick) onDuty.set(day, busy.add(String(pick._id)))
    return pick?._id
  }
  for (const batch of batches) {
    if (await Exam.exists({ batch: batch._id, date: { $gt: today } })) continue
    const kind = kindOf(batch)
    const plan = kind === 'school' ? { name: 'Half Yearly Examination', type: 'mid', term: 'Term 1', marks: 80 }
      : kind === 'college' ? { name: 'End Semester Examination', type: 'final', term: 'Semester', marks: 100 }
        : { name: 'Mock Test 3 (Full syllabus)', type: 'mock', term: 'Phase 2', marks: 100 }
    let day = first
    const subjects = batch.subjects.map((name, k) => {
      day = nextFree(day, batch)
      const start = startFor(batch)
      const paper = {
        name, maxMarks: plan.marks, date: day, start, end: addMinutes(start, 180), room: batch.room,
        invigilator: invigilatorFor(day, k),
      }
      // School papers every other day (a day to prepare), others daily.
      day = addDays(day, kind === 'school' ? 2 : 1)
      return paper
    })
    await Exam.create({
      name: plan.name, type: plan.type, term: plan.term, batch: batch._id, date: subjects[0]?.date, subjects,
      admitCards: kind === 'school', holdOnDues: kind === 'school',
      instructions: 'Bring this admit card to every paper.\nReach the exam room 15 minutes before the start time.\nMobile phones and smart watches are not allowed.',
    })
    created++
  }
  return `${dated} past exams dated, ${created} upcoming exams with a full date sheet`
}

/* ── Library ── */

const BOOKS = [
  ['Mathematics Textbook for Class X', 'NCERT', 'Textbook', 'Mathematics', 'NCERT', 12, 'A-1', 180],
  ['Science Textbook for Class X', 'NCERT', 'Textbook', 'Science', 'NCERT', 12, 'A-1', 190],
  ['First Flight (English Class X)', 'NCERT', 'Textbook', 'English', 'NCERT', 10, 'A-2', 95],
  ['Kshitij Bhag 2 (Hindi Class X)', 'NCERT', 'Textbook', 'Hindi', 'NCERT', 8, 'A-2', 85],
  ['Physics Part I (Class XII)', 'NCERT', 'Textbook', 'Physics', 'NCERT', 10, 'A-3', 200],
  ['Chemistry Part I (Class XII)', 'NCERT', 'Textbook', 'Chemistry', 'NCERT', 10, 'A-3', 210],
  ['Concepts of Physics Vol. 1', 'H. C. Verma', 'Reference', 'Physics', 'Bharati Bhawan', 6, 'B-1', 495],
  ['Concepts of Physics Vol. 2', 'H. C. Verma', 'Reference', 'Physics', 'Bharati Bhawan', 6, 'B-1', 495],
  ['Problems in General Physics', 'I. E. Irodov', 'Reference', 'Physics', 'Arihant', 3, 'B-1', 375],
  ['Organic Chemistry', 'Morrison & Boyd', 'Reference', 'Chemistry', 'Pearson', 2, 'B-2', 890],
  ['Physical Chemistry', 'O. P. Tandon', 'Reference', 'Chemistry', 'GRB', 4, 'B-2', 760],
  ['Objective Mathematics', 'R. D. Sharma', 'Reference', 'Mathematics', 'Dhanpat Rai', 5, 'B-3', 820],
  ['Trueman\'s Elementary Biology Vol. 1', 'K. N. Bhatia', 'Reference', 'Biology', 'Trueman', 4, 'B-4', 650],
  ['Let Us C', 'Yashavant Kanetkar', 'Textbook', 'Programming in C', 'BPB', 8, 'C-1', 399],
  ['Data Structures Using C', 'Reema Thareja', 'Textbook', 'Data Structures', 'Oxford', 5, 'C-1', 545],
  ['Database System Concepts', 'Silberschatz, Korth', 'Textbook', 'DBMS', 'McGraw Hill', 5, 'C-2', 925],
  ['Java: The Complete Reference', 'Herbert Schildt', 'Textbook', 'Java Programming', 'McGraw Hill', 4, 'C-2', 799],
  ['Digital Design', 'M. Morris Mano', 'Textbook', 'Digital Electronics', 'Pearson', 4, 'C-3', 610],
  ['Discrete Mathematics and Its Applications', 'Kenneth Rosen', 'Textbook', 'Discrete Mathematics', 'McGraw Hill', 3, 'C-3', 950],
  ['Word Power Made Easy', 'Norman Lewis', 'Reference', 'English', 'Penguin', 6, 'D-1', 199],
  ['High School English Grammar', 'Wren & Martin', 'Reference', 'Grammar', 'S. Chand', 8, 'D-1', 450],
  ['Wings of Fire', 'A. P. J. Abdul Kalam', 'Biography', null, 'Universities Press', 4, 'E-1', 299],
  ['The Discovery of India', 'Jawaharlal Nehru', 'History', 'Social Science', 'Penguin', 2, 'E-1', 499],
  ['Godan', 'Munshi Premchand', 'Fiction', 'Hindi', 'Rajkamal', 3, 'E-2', 250],
  ['Malgudi Days', 'R. K. Narayan', 'Fiction', 'English', 'Indian Thought', 3, 'E-2', 225],
  ['The Alchemist', 'Paulo Coelho', 'Fiction', null, 'HarperCollins', 3, 'E-2', 299],
  ['Ignited Minds', 'A. P. J. Abdul Kalam', 'Non-fiction', null, 'Penguin', 2, 'E-3', 250],
  ['India Year Book 2026', 'Publications Division', 'Reference', 'Social Science', 'Govt. of India', 1, 'R-1', 375],
  ['Oxford Advanced Learner\'s Dictionary', 'Oxford', 'Reference', 'English', 'Oxford', 2, 'R-1', 995],
  ['Atlas (School Edition)', 'Oxford', 'Reference', 'Social Science', 'Oxford', 4, 'R-2', 425],
]

async function seedLibrary(today) {
  const finePerDay = (await Setting.findOne({}, 'libraryFinePerDay').lean())?.libraryFinePerDay ?? 2
  const start = await Book.countDocuments()
  const books = await Book.insertMany(BOOKS.map(([title, author, category, subject, publisher, copies, shelf, price], i) => ({
    title, author, category, subject: subject || undefined, publisher, copies, shelf, price, language: subject === 'Hindi' ? 'Hindi' : 'English',
    accessionNo: `LIB-${String(start + i + 1).padStart(4, '0')}`, isbn: `978-81-${between(1000, 9999)}-${between(100, 999)}-${between(0, 9)}`,
  })))
  const students = await Student.find({ status: 'active' }, '_id').lean()
  const staff = await Staff.find({ status: 'active' }, '_id').lean()
  const issues = []
  for (let i = 0; i < 34; i++) {
    const book = books[i % books.length]
    const issuedOn = addDays(today, -between(2, 45))
    const dueOn = addDays(issuedOn, 14)
    const back = rand() < 0.45 && dueOn < addDays(today, 10)
    const returnedOn = back ? addDays(issuedOn, between(5, 22)) : undefined
    const returned = returnedOn && returnedOn <= today
    const late = returned ? Math.max(0, Math.round((new Date(returnedOn) - new Date(dueOn)) / 86400000)) : 0
    const toStaff = i % 9 === 4
    issues.push({
      book: book._id, memberType: toStaff ? 'staff' : 'student',
      ...(toStaff ? { staff: pickOne(staff)._id } : { student: students[(i * 7) % students.length]._id }),
      issuedOn, dueOn, returnedOn: returned ? returnedOn : undefined, status: returned ? 'returned' : 'issued',
      fine: late * finePerDay, finePaid: late > 0 && rand() < 0.6, issuedBy: 'Librarian', returnedTo: returned ? 'Librarian' : undefined,
    })
  }
  issues.push({ book: books[9]._id, memberType: 'student', student: students[3]._id, issuedOn: addDays(today, -70), dueOn: addDays(today, -56), returnedOn: addDays(today, -20), status: 'lost', fine: books[9].price, finePaid: false, issuedBy: 'Librarian', notes: 'Reported lost; price charged.' })
  await BookIssue.insertMany(issues)
  return `${books.length} books, ${issues.length} issues`
}

/* ── Transport ── */

const ROUTES = [
  {
    name: 'Jagatpura - Malviya Nagar', code: 'R1', vehicle: 0, start: '06:50', end: '15:10', km: 18, fee: 1800,
    stops: [['Jagatpura Phatak', 4, '06:55', '14:55', 2000, 26.8195, 75.8513], ['Malviya Nagar Sec 6', 3, '07:10', '14:40', 1800, 26.8549, 75.8243], ['Gaurav Tower', 2, '07:18', '14:32', 1600, 26.8536, 75.8055], ['Raja Park', 1, '07:30', '14:20', 1400, 26.8946, 75.8261]],
  },
  {
    name: 'Vaishali Nagar - Mansarovar', code: 'R2', vehicle: 1, start: '06:45', end: '15:15', km: 21, fee: 1900,
    stops: [['Mansarovar Metro', 4, '06:50', '15:00', 2100, 26.8711, 75.7610], ['Shyam Nagar', 3, '07:05', '14:45', 1900, 26.8861, 75.7725], ['Vaishali Nagar Circle', 2, '07:15', '14:35', 1700, 26.9115, 75.7432], ['Sodala', 1, '07:28', '14:22', 1500, 26.8987, 75.7744]],
  },
  {
    name: 'C-Scheme - Bani Park', code: 'R3', vehicle: 2, start: '07:05', end: '14:50', km: 9, fee: 1200,
    stops: [['Bani Park', 2, '07:15', '14:35', 1300, 26.9277, 75.7950], ['C-Scheme (Ashok Marg)', 1, '07:25', '14:25', 1200, 26.9065, 75.8030]],
  },
]
// Student address (seed localities) → route and stop.
const AREA_STOP = { Jagatpura: [0, 0], 'Malviya Nagar': [0, 1], 'Raja Park': [0, 3], Mansarovar: [1, 0], 'Vaishali Nagar': [1, 2], 'C-Scheme': [2, 1] }

async function seedTransport(today) {
  const staff = await Staff.find({ status: 'active' }).sort({ name: 1 }).lean()
  const vehicles = await Vehicle.insertMany([
    { number: 'RJ14 PB 2231', model: 'Tata LP 912 (Starbus)', type: 'bus', capacity: 42, driverName: 'Ram Singh Rathore', driverPhone: phone(), driverLicense: 'RJ14 20110034567', conductorName: 'Mohan Lal', conductorPhone: phone(), insuranceExpiry: addDays(today, 12), fitnessExpiry: addDays(today, 140), pucExpiry: addDays(today, 60), permitExpiry: addDays(today, 300), gpsDeviceId: '358240051111110', wings: ['school'] },
    { number: 'RJ14 PC 4410', model: 'Ashok Leyland Lynx', type: 'bus', capacity: 36, driverName: 'Bhanwar Lal Meena', driverPhone: phone(), driverLicense: 'RJ14 20140098812', conductorName: 'Suresh Kumar', conductorPhone: phone(), insuranceExpiry: addDays(today, 210), fitnessExpiry: addDays(today, 25), pucExpiry: addDays(today, 90), permitExpiry: addDays(today, 260), gpsDeviceId: '358240051111128', wings: ['school', 'college'] },
    { number: 'RJ14 TA 7781', model: 'Force Traveller 17-seater', type: 'van', capacity: 17, driverName: 'Imran Khan', driverPhone: phone(), driverLicense: 'RJ14 20160045501', insuranceExpiry: addDays(today, 180), fitnessExpiry: addDays(today, 200), pucExpiry: addDays(today, -3), permitExpiry: addDays(today, 330) },
    { number: 'RJ14 CA 1209', model: 'Maruti Eeco', type: 'van', capacity: 7, driverName: 'Gopal Sharma', driverPhone: phone(), insuranceExpiry: addDays(today, 95), fitnessExpiry: addDays(today, 120), status: 'maintenance', notes: 'Clutch plate replacement at the workshop.' },
  ].map((v) => ({ ...v, trackingToken: crypto.randomBytes(12).toString('hex') })))
  const routes = []
  for (const [i, r] of ROUTES.entries()) {
    routes.push(await TransportRoute.create({
      name: r.name, code: r.code, vehicle: vehicles[r.vehicle]._id, incharge: staff[(i * 3 + 2) % staff.length]._id,
      startTime: r.start, endTime: r.end, totalKm: r.km, monthlyFee: r.fee,
      stops: [{ name: 'Campus (Civil Lines)', sequence: 0, pickupTime: '07:45', dropTime: '14:05', fee: 0, lat: 26.9093, lng: 75.7915 },
        ...r.stops.map(([name, sequence, pickupTime, dropTime, fee, lat, lng]) => ({ name, sequence, pickupTime, dropTime, fee, lat, lng }))],
    }))
  }
  // Students living on a route take the bus (school and college).
  const batches = await Batch.find({ type: { $in: ['school', 'college'] } }, '_id').lean()
  const students = await Student.find({ status: 'active', batch: { $in: batches.map((b) => b._id) } }).sort({ admissionNo: 1 }).lean()
  const start = `${monthOf(today, 2)}-01`
  const assignments = []
  const left = []
  for (const s of students) {
    const area = Object.keys(AREA_STOP).find((a) => s.address?.includes(a))
    if (!area || rand() < 0.3) { left.push(s); continue }
    const [ri, si] = AREA_STOP[area]
    const route = routes[ri]
    const stop = route.stops.find((x) => x.name === ROUTES[ri].stops[si][0])
    assignments.push({ student: s._id, route: route._id, stop: stop._id, stopName: stop.name, monthlyFee: stop.fee || route.monthlyFee, startDate: start, pickup: true, drop: rand() > 0.1 })
  }
  const saved = await TransportAssignment.insertMany(assignments)
  // Invoices: two months back (paid), last month (mostly paid), this month (due).
  const invoices = []
  for (const a of saved) {
    for (const back of [2, 1, 0]) {
      const month = monthOf(today, back)
      const dueDate = `${month}-10`
      const paid = back === 2 ? true : back === 1 ? rand() < 0.75 : rand() < 0.3
      invoices.push({
        student: a.student, route: a.route, assignment: a._id, month, amount: a.monthlyFee, dueDate,
        paid: paid ? a.monthlyFee : 0, status: paid ? 'paid' : dueDate < today ? 'overdue' : 'due',
        ...(paid ? { paidOn: addDays(dueDate, between(-6, 3)), mode: pickOne(['upi', 'cash', 'upi', 'bank']), receiptNo: `TR-${month.replace('-', '')}-${String(invoices.length + 1).padStart(4, '0')}` } : {}),
      })
    }
  }
  await TransportInvoice.insertMany(invoices)
  // Boarding register for the last five school days.
  const register = []
  for (const day of workdaysBefore(today, 5)) {
    for (const a of saved) {
      const absent = rand() < 0.07
      for (const direction of ['pickup', 'drop']) {
        if (direction === 'drop' && !a.drop) continue
        register.push({ student: a.student, route: a.route, date: day, direction, status: absent ? 'absent' : 'boarded', stopName: a.stopName, at: new Date(`${day}T${direction === 'pickup' ? '07:20' : '14:30'}:00+05:30`) })
      }
    }
  }
  await TransportAttendance.insertMany(register)
  // Two parents asking for a seat.
  const requests = left.slice(0, 2).map((s, i) => {
    const route = routes[i]
    const stop = route.stops[1]
    return { student: s._id, route: route._id, stop: stop._id, stopName: stop.name, monthlyFee: stop.fee || route.monthlyFee, startDate: `${monthOf(today, -1)}-01`, note: 'Both ways please, from next month.', requestedByName: s.guardianName, requestedByRole: 'parent', status: 'pending' }
  })
  if (requests.length) await TransportRequest.insertMany(requests)
  return `${vehicles.length} vehicles, ${routes.length} routes, ${saved.length} students on buses, ${invoices.length} invoices, ${register.length} boarding marks, ${requests.length} requests`
}

/* ── Payroll ── */

async function seedPayroll(today) {
  const staff = await Staff.find({ status: 'active' }).sort({ name: 1 }).lean()
  const have = new Set((await SalaryStructure.find({}, 'staff').lean()).map((s) => String(s.staff)))
  const banks = [['State Bank of India', 'SBIN0031245'], ['HDFC Bank', 'HDFC0001892'], ['Punjab National Bank', 'PUNB0245600'], ['ICICI Bank', 'ICIC0000654']]
  const structures = []
  for (const s of staff) {
    if (have.has(String(s._id))) continue
    const ctc = s.salary || 30000
    const basic = Math.round((ctc * 0.5) / 100) * 100
    const [bankName, ifsc] = pickOne(banks)
    structures.push({
      staff: s._id, basic,
      earnings: [{ name: 'HRA', calc: 'percent', value: 40 }, { name: 'DA', calc: 'percent', value: 10 }, { name: 'Conveyance', calc: 'fixed', value: 1600 }, { name: 'Special allowance', calc: 'fixed', value: Math.max(0, ctc - basic * 1.5 - 1600) }],
      deductions: [], pf: ctc >= 30000, esi: ctc <= 21000, professionalTax: ctc >= 25000 ? 200 : 0, tds: ctc >= 60000 ? 2500 : 0,
      paymentMode: 'bank', bankName, ifsc, accountNo: String(between(10000000000, 99999999999)),
      pan: `ABC${pickOne(['P', 'P', 'C'])}${String.fromCharCode(65 + between(0, 25))}${between(1000, 9999)}${String.fromCharCode(65 + between(0, 25))}`,
      uan: ctc >= 30000 ? String(between(100000000000, 999999999999)) : undefined,
    })
  }
  if (structures.length) await SalaryStructure.insertMany(structures)

  const byStaff = Object.fromEntries((await SalaryStructure.find().lean()).map((x) => [String(x.staff), x]))
  const structureOf = (s) => {
    const x = byStaff[String(s._id)] || { basic: s.salary || 0 }
    return { basic: x.basic || 0, earnings: x.earnings || [], deductions: x.deductions || [], pf: !!x.pf, pfCap: x.pfCap || 15000, esi: !!x.esi, professionalTax: x.professionalTax || 0, tds: x.tds || 0 }
  }
  // Advances: one being recovered, one fully recovered.
  const advances = []
  if (staff[3]) advances.push({ staff: staff[3]._id, kind: 'advance', amount: 15000, givenOn: `${monthOf(today, 2)}-05`, monthlyDeduction: 5000, recovered: 10000, mode: 'bank', status: 'open', wings: staff[3].wings || [], note: 'Medical emergency' })
  if (staff[6]) advances.push({ staff: staff[6]._id, kind: 'loan', amount: 60000, givenOn: `${monthOf(today, 5)}-12`, monthlyDeduction: 6000, recovered: 24000, mode: 'bank', status: 'open', wings: staff[6].wings || [], note: 'Two-wheeler loan, 10 instalments' })
  if (staff[8]) advances.push({ staff: staff[8]._id, kind: 'advance', amount: 8000, givenOn: `${monthOf(today, 4)}-02`, monthlyDeduction: 4000, recovered: 8000, mode: 'cash', status: 'closed', wings: staff[8].wings || [] })
  if (advances.length) await SalaryAdvance.insertMany(advances)

  // Payslips for the last three months: older months paid, last month approved.
  let created = 0
  for (const back of [3, 2, 1]) {
    const month = monthOf(today, back)
    const [yy, mm] = month.split('-').map(Number)
    const workingDays = new Date(yy, mm, 0).getDate()
    const existing = new Set((await Payslip.find({ month }, 'staff').lean()).map((p) => String(p.staff)))
    let seq = await Payslip.countDocuments({ month })
    for (const s of staff) {
      if (existing.has(String(s._id)) || (s.joiningDate && s.joiningDate.slice(0, 7) > month)) continue
      const paidDays = workingDays - (rand() < 0.2 ? between(1, 2) : 0)
      const calc = computeSlip({ structure: structureOf(s), workingDays, paidDays, additions: back === 1 && rand() < 0.2 ? [{ name: 'Exam duty allowance', amount: 1500 }] : [] })
      seq++
      await Payslip.create({
        staff: s._id, month, slipNo: `PS-${month.replace('-', '')}-${String(seq).padStart(4, '0')}`, wings: s.wings || [], staffName: s.name, designation: s.designation, department: s.department,
        structure: structureOf(s), workingDays, paidDays, ...calc,
        status: back === 1 ? 'approved' : 'paid', approvedBy: 'Admin', approvedAt: new Date(`${month}-28T12:00:00`),
        ...(back === 1 ? {} : { paidOn: addDays(`${monthOf(today, back - 1)}-01`, 0), mode: 'bank', reference: `NEFT${between(100000, 999999)}` }),
      })
      created++
    }
    // Earlier draft slips of a finished month are shown as paid.
    if (back >= 2) await Payslip.updateMany({ month, status: 'draft' }, { $set: { status: 'paid', approvedBy: 'Admin', paidOn: `${monthOf(today, back - 1)}-01`, mode: 'bank' } })
  }
  return `${structures.length} salary structures, ${advances.length} advances, ${created} payslips`
}

/* ── Finance ledger ── */

async function seedFinance(today) {
  const admin = await User.findOne({ role: 'superadmin' }, 'name').lean()
  const rows = []
  const add = (type, category, amount, date, party, extra = {}) => rows.push({ type, category, amount, date, party, mode: extra.mode || pickOne(['bank', 'upi', 'cash', 'cheque']), reference: extra.reference, wing: extra.wing, note: extra.note })
  for (const back of [3, 2, 1, 0]) {
    const m = monthOf(today, back)
    const d = (day) => {
      const date = `${m}-${pad(day)}`
      return date > today ? null : date
    }
    const put = (day, ...args) => { const date = d(day); if (date) add(args[0], args[1], args[2], date, args[3], args[4]) }
    put(1, 'expense', 'Rent', 85000, 'Sharma Properties', { mode: 'bank', reference: `RENT/${m}`, note: 'Coaching block rent' })
    put(5, 'expense', 'Electricity', between(38000, 52000), 'JVVNL', { mode: 'bank', reference: `K-${between(100000, 999999)}` })
    put(6, 'expense', 'Water', between(3500, 5200), 'PHED Jaipur', { mode: 'upi' })
    put(7, 'expense', 'Internet & Phone', 4720, 'Airtel Business', { mode: 'bank' })
    put(10, 'expense', 'Housekeeping', 28000, 'CleanPro Services', { mode: 'bank', reference: `INV-${between(1000, 9999)}` })
    put(10, 'expense', 'Security', 36000, 'Shield Security Agency', { mode: 'bank' })
    put(between(11, 18), 'expense', 'Fuel', between(42000, 61000), 'Indian Oil, Civil Lines', { mode: 'card', wing: 'school', note: 'Bus diesel' })
    put(between(12, 20), 'expense', 'Stationery & Printing', between(6000, 18000), 'Gupta Stationers', { mode: 'cash', note: 'Answer sheets and registers' })
    put(between(14, 22), 'expense', 'Repairs & Maintenance', between(4000, 22000), pickOne(['Ravi Electricals', 'Aqua RO Service', 'Kumar Carpenters']), { mode: 'cash' })
    put(between(15, 25), 'expense', 'Marketing', between(12000, 30000), pickOne(['Dainik Bhaskar', 'Meta Ads', 'Rajasthan Patrika']), { mode: 'bank', wing: 'coaching', note: 'Admission campaign' })
    put(28, 'expense', 'Bank Charges', between(180, 650), 'HDFC Bank', { mode: 'bank' })
    put(between(3, 9), 'income', 'Admission Form Sale', between(6, 22) * 500, 'Walk-in applicants', { mode: 'cash' })
    put(between(8, 16), 'income', 'Books & Uniform Sale', between(18000, 46000), 'Students', { mode: 'upi', wing: 'school' })
    put(between(10, 26), 'income', 'Canteen', between(9000, 16000), 'Annapurna Canteen (licence fee)', { mode: 'bank' })
    put(25, 'income', 'Interest', between(2100, 3600), 'HDFC Bank (FD interest)', { mode: 'bank' })
  }
  add('expense', 'Furniture & Equipment', 148000, `${monthOf(today, 2)}-18`, 'Godrej Interio', { mode: 'cheque', reference: 'CHQ 004512', note: '40 dual desks for Class 10' })
  add('expense', 'Lab & Library', 36500, `${monthOf(today, 1)}-09`, 'Scientific Traders', { mode: 'bank', note: 'Chemistry lab glassware' })
  add('expense', 'Events & Functions', 42000, `${monthOf(today, 1)}-14`, 'Shubh Tent House', { mode: 'bank', note: "Children's Day fun fair" })
  add('expense', 'Vehicle Maintenance', 18400, `${monthOf(today, 1)}-21`, 'Tata Motors Service', { mode: 'bank', wing: 'school', note: 'RJ14 PB 2231 servicing' })
  add('income', 'Donation', 51000, `${monthOf(today, 2)}-02`, 'Shri Ramesh Agarwal (alumni parent)', { mode: 'cheque', note: 'For the library' })
  add('income', 'Hall / Ground Rent', 15000, `${monthOf(today, 1)}-17`, 'Jaipur Chess Association', { mode: 'bank' })
  add('income', 'Scrap Sale', 3800, `${monthOf(today, 1)}-27`, 'Kabadi', { mode: 'cash' })
  const seqs = {}
  const docs = rows.filter((r) => r.date <= today).sort((a, b) => a.date.localeCompare(b.date)).map((r) => {
    const prefix = `${r.type === 'income' ? 'INC' : 'EXP'}-${r.date.slice(0, 4)}-`
    seqs[prefix] = (seqs[prefix] ?? 0) + 1
    return { ...r, prefix, createdBy: admin?._id, createdByName: admin?.name || 'Admin' }
  })
  // Continue the voucher series already in the ledger.
  for (const prefix of Object.keys(seqs)) seqs[prefix] = await FinanceEntry.countDocuments({ voucherNo: new RegExp(`^${prefix}\\d+$`) })
  await FinanceEntry.insertMany(docs.map(({ prefix, ...r }) => ({ ...r, voucherNo: `${prefix}${String(++seqs[prefix]).padStart(5, '0')}` })))
  return `${docs.length} income / expense entries`
}

/* ── Biometric attendance ── */

async function seedBiometric(today) {
  const settings = await bioSettings()
  const device = await BiometricDevice.create({
    name: 'Main gate', kind: 'essl', serialNo: 'DEMO7233360123', location: 'Reception, ground floor', status: 'active', acceptFrom: addDays(today, -30),
    lastSeenAt: new Date(Date.now() - 3 * 60000), lastIp: '49.36.112.18', info: { users: 0, fingerprints: 0, logs: 0, firmware: 'Ver 6.60 Apr 28 2023' }, createdBy: 'Admin',
  })
  await BiometricDevice.create({ name: 'Staff room tablet', kind: 'kiosk', token: crypto.randomBytes(16).toString('hex'), location: 'Staff room, first floor', status: 'active', createdBy: 'Admin' })
  // Machine IDs from 1001 for staff without one.
  const staff = await Staff.find({ status: 'active' }).sort({ name: 1 })
  let next = 1001
  const used = new Set((await Staff.find({ bioId: { $type: 'string' } }, 'bioId').lean()).map((s) => s.bioId))
  for (const s of staff) {
    if (s.bioId) continue
    while (used.has(String(next))) next++
    s.bioId = String(next)
    used.add(s.bioId)
    await s.save()
  }
  const rows = []
  const days = workdaysBefore(today, 12)
  for (const s of staff) {
    const punctual = rand()
    for (const day of days) {
      if (rand() < 0.05) continue // absent
      const lateBy = rand() < (punctual > 0.6 ? 0.08 : 0.3) ? between(12, 55) : 0
      const inTime = `${addMinutes('08:40', between(0, 18) + lateBy)}:${pad(between(0, 59))}`
      const halfDay = rand() < 0.04
      const outTime = `${addMinutes(halfDay ? '13:00' : '17:00', between(-5, 45))}:${pad(between(0, 59))}`
      const source = rand() < 0.85 ? 'device' : 'phone'
      for (const time of [inTime, outTime]) {
        rows.push({ person: { type: 'staff', doc: s.toObject() }, bioId: s.bioId, date: day, time, source, ...(source === 'device' ? { device: device._id, verify: 'fingerprint' } : { verify: 'passkey' }) })
      }
    }
    // Today: most are in already.
    if (rand() < 0.85) rows.push({ person: { type: 'staff', doc: s.toObject() }, bioId: s.bioId, date: today, time: `${addMinutes('08:42', between(0, 30))}:${pad(between(0, 59))}`, source: 'device', device: device._id, verify: 'fingerprint' })
  }
  // A few unknown IDs on the machine (people not linked yet).
  for (const day of days.slice(-3)) rows.push({ bioId: '2045', date: day, time: `08:5${between(0, 9)}:10`, source: 'device', device: device._id, verify: 'fingerprint' })
  const { results } = await savePunches(rows, settings)
  await BiometricDevice.updateOne({ _id: device._id }, { $set: { 'info.users': staff.length + 1, 'info.fingerprints': staff.length * 2, 'info.logs': rows.length, deviceUsers: { 2045: 'Ramesh (peon)' } } })
  return `2 devices, ${results.filter((r) => r.status === 'saved').length} punches over ${days.length + 1} days`
}

/* ── Student attendance up to today ── */

// The first seed marks attendance for 35 days before it ran; this fills every school day
// since then (and any day a student was left unmarked), so the dashboard trend and the
// at-risk list use current data. Each student
// keeps roughly the attendance rate they already had. Days already marked are left alone.
async function seedStudentAttendance(today) {
  const students = await Student.find({ status: 'active' }, 'batch admissionDate').lean()
  const holidays = await CalendarEvent.find({ type: 'holiday', batch: null, audience: { $in: ['all', 'students'] } }, 'start end').lean()
  const isHoliday = (d) => holidays.some((h) => d >= h.start && d <= (h.end || h.start))
  const stats = Object.fromEntries((await Attendance.aggregate([
    { $group: { _id: '$student', p: { $sum: { $cond: [{ $eq: ['$status', 'P'] }, 1, 0] } }, n: { $sum: 1 } } },
  ])).map((x) => [String(x._id), x.n ? x.p / x.n : 0.85]))
  // Per class: from its first register, every school day nobody marked for a student is filled.
  const firstTaken = Object.fromEntries((await Attendance.aggregate([
    { $match: { status: { $in: ['P', 'A'] } } },
    { $group: { _id: '$batch', first: { $min: '$date' } } },
  ])).map((x) => [String(x._id), x.first]))
  const taken = new Set((await Attendance.find({ date: { $gte: addDays(today, -400) } }, 'student date').lean()).map((a) => `${a.student}:${a.date}`))
  const rows = []
  for (const s of students) {
    const batch = String(s.batch)
    const from = firstTaken[batch] || addDays(today, -60)
    const pPresent = Math.min(0.98, Math.max(0.55, stats[String(s._id)] ?? 0.85))
    for (let day = from; day <= today; day = addDays(day, 1)) {
      if (isSunday(day) || isHoliday(day) || taken.has(`${s._id}:${day}`)) continue
      if (s.admissionDate && day < String(s.admissionDate).slice(0, 10)) continue
      const r = rand()
      rows.push({ student: s._id, batch: s.batch, date: day, status: r < pPresent ? 'P' : r < pPresent + 0.03 ? 'L' : 'A' })
    }
  }
  if (rows.length) await Attendance.insertMany(rows, { ordered: false })
  return `${rows.length} attendance marks`
}

/* ── Staff self-service: My Attendance + My Payslips ── */

// Gives every login that opens My Attendance / My Payslips something to see:
// admin logins get a staff record, attendance goes back to April (the start of the
// academic year), and payslips cover every month from April.
async function seedStaffHistory(today) {
  const start = `${monthOf(today, 8)}-01`

  // 1. Admin logins without a staff record: super admin = the principal, wing admins get their own.
  const linked = new Set((await User.find({ staff: { $ne: null } }, 'staff').lean()).map((u) => String(u.staff)))
  const superAdmin = await User.findOne({ role: 'superadmin', staff: null })
  const principal = await Staff.findOne({ designation: 'Principal' })
  let linkedNow = 0
  if (superAdmin && principal && !linked.has(String(principal._id))) {
    superAdmin.staff = principal._id
    await superAdmin.save()
    linkedNow++
  }
  const ROLE = { school: ['Vice Principal', 'Administration', 78000], college: ['Director, College Wing', 'Administration', 95000], coaching: ['Centre Head', 'Administration', 72000] }
  const usedIds = new Set((await Staff.find({ bioId: { $type: 'string' } }, 'bioId').lean()).map((s) => s.bioId))
  let nextId = 1012
  for (const u of await User.find({ role: 'admin', staff: null })) {
    const wing = u.wings?.[0]
    const [designation, department, salary] = ROLE[wing] || ['Administrator', 'Administration', 70000]
    while (usedIds.has(String(nextId))) nextId++
    usedIds.add(String(nextId))
    const staff = await Staff.create({
      name: u.name, designation, department, phone: phone(), email: u.loginId, salary, joiningDate: `${monthOf(today, 20)}-01`,
      wings: wing ? [wing] : [], bioId: String(nextId),
    })
    u.staff = staff._id
    await u.save()
    linkedNow++
  }

  // Salary structures for staff that have none (the new admin staff).
  const haveStructure = new Set((await SalaryStructure.find({}, 'staff').lean()).map((s) => String(s.staff)))
  const staff = await Staff.find({ status: 'active' }).sort({ name: 1 }).lean()
  const newStructures = staff.filter((s) => !haveStructure.has(String(s._id))).map((s) => {
    const ctc = s.salary || 30000
    const basic = Math.round((ctc * 0.5) / 100) * 100
    return {
      staff: s._id, basic,
      earnings: [{ name: 'HRA', calc: 'percent', value: 40 }, { name: 'DA', calc: 'percent', value: 10 }, { name: 'Conveyance', calc: 'fixed', value: 1600 }, { name: 'Special allowance', calc: 'fixed', value: Math.max(0, ctc - basic * 1.5 - 1600) }],
      deductions: [], pf: true, esi: false, professionalTax: 200, tds: ctc >= 60000 ? 2500 : 0,
      paymentMode: 'bank', bankName: 'HDFC Bank', ifsc: 'HDFC0001892', accountNo: String(between(10000000000, 99999999999)), uan: String(between(100000000000, 999999999999)),
    }
  })
  if (newStructures.length) await SalaryStructure.insertMany(newStructures)

  // 2. Attendance from April up to the day before each person's first punch (all of it for new staff).
  const settings = await bioSettings()
  const device = await BiometricDevice.findOne({ kind: 'essl' }).lean()
  const holidays = await CalendarEvent.find({ type: 'holiday', batch: null, audience: { $in: ['all', 'staff'] } }, 'start end').lean()
  const isHoliday = (d) => holidays.some((h) => d >= h.start && d <= (h.end || h.start))
  const firstPunch = Object.fromEntries((await Punch.aggregate([{ $match: { staff: { $ne: null } } }, { $group: { _id: '$staff', first: { $min: '$date' } } }])).map((x) => [String(x._id), x.first]))
  const { saved, leaves } = await saveStaffDays(staff.map((s) => ({ staff: s, from: s.joiningDate > start ? s.joiningDate : start, until: firstPunch[String(s._id)] || addDays(today, 1) })), { today, device, isHoliday, settings })

  // 3. Payslips: every month from April that a staff member has none for. Unpaid days = absences.
  const absences = {}
  for (const a of await StaffAttendance.find({ date: { $gte: start }, status: { $in: ['A', 'HD'] } }, 'staff date status').lean()) {
    const key = `${a.staff}:${a.date.slice(0, 7)}`
    absences[key] = (absences[key] || 0) + (a.status === 'A' ? 1 : 0.5)
  }
  const byStaff = Object.fromEntries((await SalaryStructure.find().lean()).map((x) => [String(x.staff), x]))
  let slips = 0
  for (let back = 8; back >= 1; back--) {
    const month = monthOf(today, back)
    const [yy, mm] = month.split('-').map(Number)
    const workingDays = new Date(yy, mm, 0).getDate()
    const existing = new Set((await Payslip.find({ month }, 'staff').lean()).map((p) => String(p.staff)))
    let seq = await Payslip.countDocuments({ month })
    for (const s of staff) {
      if (existing.has(String(s._id)) || (s.joiningDate && s.joiningDate.slice(0, 7) > month)) continue
      const x = byStaff[String(s._id)] || { basic: s.salary || 0 }
      const structure = { basic: x.basic || 0, earnings: x.earnings || [], deductions: x.deductions || [], pf: !!x.pf, pfCap: x.pfCap || 15000, esi: !!x.esi, professionalTax: x.professionalTax || 0, tds: x.tds || 0 }
      const paidDays = Math.max(0, workingDays - (absences[`${s._id}:${month}`] || 0))
      const calc = computeSlip({ structure, workingDays, paidDays })
      seq++
      await Payslip.create({
        staff: s._id, month, slipNo: `PS-${month.replace('-', '')}-${String(seq).padStart(4, '0')}`, wings: s.wings || [], staffName: s.name, designation: s.designation, department: s.department,
        structure, workingDays, paidDays, ...calc,
        status: back === 1 ? 'approved' : 'paid', approvedBy: 'Admin', approvedAt: new Date(`${month}-28T12:00:00`),
        ...(back === 1 ? {} : { paidOn: `${monthOf(today, back - 1)}-01`, mode: 'bank', reference: `NEFT${between(100000, 999999)}` }),
      })
      slips++
    }
  }
  return `${linkedNow} admin logins linked to staff, ${saved} punches + ${leaves.length} leave days since ${start}, ${slips} payslips`
}

// Staff punches (in + out, today only in) or a leave day, for each { staff, from, until } (until exclusive).
async function saveStaffDays(list, { today, device, isHoliday, settings }) {
  const rows = []
  const leaves = []
  for (const { staff: s, from, until } of list) {
    if (!s.bioId) continue
    const punctual = rand()
    for (let day = from; day < until && day <= today; day = addDays(day, 1)) {
      if (isSunday(day) || isHoliday(day)) continue
      const roll = rand()
      if (roll < 0.03) continue // absent
      if (roll < 0.07) { leaves.push({ staff: s._id, date: day, status: 'L', manual: true, note: pickOne(['Casual leave', 'Sick leave', 'Family function', 'Medical appointment']), by: 'Admin' }); continue }
      const lateBy = rand() < (punctual > 0.6 ? 0.08 : 0.3) ? between(12, 55) : 0
      const inTime = `${addMinutes('08:40', between(0, 18) + lateBy)}:${pad(between(0, 59))}`
      const halfDay = rand() < 0.03
      const source = rand() < 0.85 && device ? 'device' : 'phone'
      const extra = source === 'device' ? { device: device._id, verify: 'fingerprint' } : { verify: 'passkey' }
      rows.push({ person: { type: 'staff', doc: s }, bioId: s.bioId, date: day, time: inTime, source, ...extra })
      if (day === today) continue // today: only the punch in so far
      rows.push({ person: { type: 'staff', doc: s }, bioId: s.bioId, date: day, time: `${addMinutes(halfDay ? '13:00' : '17:00', between(-5, 45))}:${pad(between(0, 59))}`, source, ...extra })
    }
  }
  let saved = 0
  for (let i = 0; i < rows.length; i += 2000) saved += (await savePunches(rows.slice(i, i + 2000), settings)).results.filter((r) => r.status === 'saved').length
  if (leaves.length) await StaffAttendance.bulkWrite(leaves.map((l) => ({ updateOne: { filter: { staff: l.staff, date: l.date }, update: { $setOnInsert: l }, upsert: true } })))
  return { saved, leaves }
}

/* ── Catch-up: runs on every `npm run seed:more`, so the demo never goes stale ── */

// Staff punches from the day after the last recorded staff attendance up to today.
async function catchUpStaff(today) {
  const last = (await StaffAttendance.findOne({}, 'date').sort({ date: -1 }).lean())?.date
  if (!last || last >= today) return 0
  const settings = await bioSettings()
  const device = await BiometricDevice.findOne({ kind: 'essl' }).lean()
  const holidays = await CalendarEvent.find({ type: 'holiday', batch: null, audience: { $in: ['all', 'staff'] } }, 'start end').lean()
  const isHoliday = (d) => holidays.some((h) => d >= h.start && d <= (h.end || h.start))
  const staff = await Staff.find({ status: 'active' }).sort({ name: 1 }).lean()
  const from = addDays(last, 1)
  const { saved } = await saveStaffDays(staff.map((s) => ({ staff: s, from: s.joiningDate > from ? s.joiningDate : from, until: addDays(today, 1) })), { today, device, isHoliday, settings })
  return saved
}

// Today's bus runs on the live map: the morning pickup (and the afternoon drop once it
// has started), as GPS pings every 30 s along each route's stops. Pings expire after 3 days.
async function catchUpGps(today) {
  const at = (hhmm) => new Date(`${today}T${hhmm}:00+05:30`)
  const now = Date.now()
  const routes = await TransportRoute.find({ status: 'active', vehicle: { $ne: null } }).lean()
  let pings = 0
  for (const r of routes) {
    if (await VehiclePing.exists({ vehicle: r.vehicle, at: { $gte: at('00:00') } })) continue
    const stops = (r.stops || []).filter((s) => s.lat && s.lng)
    if (stops.length < 2) continue
    const runs = [
      [...stops].sort((a, b) => a.pickupTime.localeCompare(b.pickupTime)).map((s) => ({ ...s, t: at(s.pickupTime) })),
      [...stops].sort((a, b) => a.dropTime.localeCompare(b.dropTime)).map((s) => ({ ...s, t: at(s.dropTime) })),
    ]
    const points = []
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i++) {
        const [a, b] = [run[i], run[i + 1]]
        const steps = Math.max(1, Math.round((b.t - a.t) / 30_000))
        for (let k = 0; k < steps; k++) {
          const f = k / steps
          const t = new Date(a.t.getTime() + k * 30_000 + (k ? 0 : 60_000)) // a minute at each stop
          if (t.getTime() > now) break
          const jitter = () => (rand() - 0.5) * 0.0006
          points.push({ vehicle: r.vehicle, lat: a.lat + (b.lat - a.lat) * f + jitter(), lng: a.lng + (b.lng - a.lng) * f + jitter(), speed: k ? between(18, 42) : 0, at: t })
        }
      }
    }
    if (!points.length) continue
    await VehiclePing.insertMany(points)
    const lastPoint = points[points.length - 1]
    await VehicleLocation.updateOne({ vehicle: r.vehicle }, { $set: { lat: lastPoint.lat, lng: lastPoint.lng, speed: lastPoint.speed, heading: between(0, 359), accuracy: between(4, 15), at: lastPoint.at, source: 'device' } }, { upsert: true })
    pings += points.length
  }
  return pings
}

export async function catchUpDemo(today = ymd()) {
  const att = await seedStudentAttendance(today)
  const staff = await catchUpStaff(today)
  const gps = await catchUpGps(today)
  console.log(`[seed-more] up to ${today}: ${att}, ${staff} staff punches, ${gps} GPS pings`)
}

/* ── Activity since the first seed (fees, results, homework, tests, notices…) ── */

const TEST_BANK = {
  'Programming in C': [
    ['Which operator gives the address of a variable?', ['*', '&', '->', '%'], 1, '& returns the address; * dereferences.'],
    ['Size of char in C is:', ['1 byte', '2 bytes', '4 bytes', 'Depends on compiler'], 0, 'sizeof(char) is always 1.'],
    ['Which loop runs at least once?', ['for', 'while', 'do-while', 'None'], 2, 'The condition is checked after the body.'],
    ['printf("%d", 7 / 2) prints:', ['3.5', '3', '4', 'Error'], 1, 'Integer division drops the fraction.'],
    ['A string in C ends with:', ['\\n', '\\0', 'EOF', '.'], 1, 'The null character marks the end.'],
  ],
  DBMS: [
    ['Which normal form removes partial dependency?', ['1NF', '2NF', '3NF', 'BCNF'], 1, '2NF: no non-key attribute depends on part of a key.'],
    ['SQL command to remove all rows but keep the table:', ['DROP', 'DELETE TABLE', 'TRUNCATE', 'REMOVE'], 2, 'TRUNCATE empties the table.'],
    ['A foreign key refers to:', ['Any column', 'A primary key of another table', 'An index', 'A view'], 1, 'It links to a candidate/primary key.'],
    ['ACID: the "I" stands for:', ['Integrity', 'Isolation', 'Index', 'Identity'], 1, 'Transactions do not see each other mid-way.'],
    ['Which join returns only matching rows?', ['LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FULL JOIN'], 2, 'INNER JOIN keeps matches only.'],
  ],
  'Spoken English': [
    ['Choose the correct sentence:', ['He go to office daily.', 'He goes to office daily.', 'He going to office daily.', 'He gone to office daily.'], 1, 'Third person singular takes -s.'],
    ['"I am looking forward ___ meeting you."', ['for', 'to', 'at', 'on'], 1, '"Look forward to" + -ing.'],
    ['Opposite of "polite":', ['Kind', 'Rude', 'Calm', 'Soft'], 1, ''],
    ['Past tense of "teach":', ['Teached', 'Taught', 'Teach', 'Tought'], 1, 'Irregular verb.'],
    ['Polite way to interrupt:', ['Stop!', 'Listen to me.', 'Sorry to interrupt, but…', 'Wait.'], 2, ''],
  ],
  Science: [
    ['SI unit of electric current:', ['Volt', 'Ohm', 'Ampere', 'Watt'], 2, ''],
    ['Which gas is released in photosynthesis?', ['CO₂', 'O₂', 'N₂', 'H₂'], 1, ''],
    ['pH of pure water at 25 °C:', ['0', '7', '14', '1'], 1, 'Neutral.'],
    ['The image formed by a plane mirror is:', ['Real and inverted', 'Virtual and erect', 'Real and erect', 'Virtual and inverted'], 1, ''],
    ['Resistances 2 Ω and 3 Ω in series give:', ['1.2 Ω', '5 Ω', '6 Ω', '1 Ω'], 1, 'Series: add them.'],
  ],
}

const HOMEWORK = {
  Mathematics: ['Quadratic equations: Exercise 4.3', 'Solve Q1 to Q12 in the notebook. Show the discriminant for each.'],
  Science: ['Life processes: diagram practice', 'Draw and label the human digestive system and a nephron.'],
  Physics: ['Current electricity: numericals', '15 numericals on Kirchhoff\'s laws and Wheatstone bridge.'],
  Chemistry: ['Chemical kinetics worksheet', 'Integrated rate law problems, half-life questions 1-12.'],
  Biology: ['Genetics: pedigree problems', 'Solve the 10 pedigree charts from the module, explain each in 2 lines.'],
  'Programming in C': ['Arrays & strings lab sheet', 'Programs 1-6: reverse a string, matrix multiplication, palindrome check. Paste code + output.'],
  DBMS: ['ER diagram: library system', 'Draw the ER diagram and convert it to tables up to 3NF.'],
  'Spoken English': ['Self-introduction recording', 'Record a 2-minute self-introduction and share the Drive link.'],
}

async function seedRecentActivity(today) {
  const counts = {}
  const accountant = await User.findOne({ role: 'accountant' }, '_id').lean()
  const teacher = await User.findOne({ role: 'teacher' }, '_id name').lean()

  // 1. Fee payments: most instalments due since mid-September are paid around their due date;
  //    some older dues are cleared late. The rest stay overdue (defaulters).
  const open = await FeeInstallment.find({ dueDate: { $lte: today } }).populate('student', 'status').lean()
  let paid = 0
  for (const inst of open.sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    const balance = inst.amount - (inst.discount || 0) - (inst.paid || 0)
    if (balance <= 0 || inst.student?.status !== 'active') continue
    const recent = inst.dueDate >= addDays(today, -80)
    if (rand() > (recent ? 0.78 : 0.3)) continue
    let paidOn = recent ? addDays(inst.dueDate, between(-12, 14)) : addDays(today, -between(5, 55))
    if (paidOn > today) paidOn = addDays(today, -between(0, 3))
    const mode = pickOne(['upi', 'upi', 'upi', 'cash', 'cash', 'bank', 'cheque', 'card'])
    const reference = { upi: `UPI${between(100000000, 999999999)}`, bank: `NEFT${between(100000, 999999)}`, cheque: `CHQ ${between(100000, 999999)}`, card: `POS${between(10000, 99999)}` }[mode]
    await recordPayment({ student: inst.student._id, installment: inst._id, amount: balance, mode, paidOn, reference, collectedBy: accountant?._id })
    paid++
  }
  counts.payments = paid

  // 2. Results: exams that are over and have marks get published.
  const done = await Exam.find({ date: { $lt: today }, published: { $ne: true } }, '_id').lean()
  let published = 0
  for (const e of done) {
    if (!(await Mark.exists({ exam: e._id }))) continue
    await Exam.updateOne({ _id: e._id }, { $set: { published: true } })
    await recomputeExam(e._id)
    published++
  }
  counts['results published'] = published

  // 3. Homework: per class, one finished (submitted + graded) and one due next week.
  const batches = await Batch.find({ status: { $ne: 'archived' } }).lean()
  const students = await Student.find({ status: 'active' }, 'batch').lean()
  const staffName = Object.fromEntries((await Staff.find({}, 'name').lean()).map((s) => [String(s._id), s.name]))
  let homework = 0
  let submissions = 0
  for (const b of batches) {
    const subjects = (b.subjects || []).filter((s) => HOMEWORK[s])
    const kids = students.filter((s) => String(s.batch) === String(b._id))
    for (const [k, due] of [[0, addDays(today, -between(8, 16))], [1, addDays(today, between(3, 7))]]) {
      const subject = subjects[k % Math.max(1, subjects.length)] || (b.subjects || [])[0]
      const [title, instructions] = HOMEWORK[subject] || [`${subject}: revision assignment`, 'Answer the questions shared in class.']
      const a = await Assignment.create({ title, instructions, batch: b._id, subject, dueDate: due, maxMarks: 20, allowLate: true, status: 'published', createdBy: teacher?._id, teacherName: staffName[String(b.classTeacher)] || teacher?.name, createdAt: new Date(`${addDays(due, -7)}T10:00:00+05:30`) })
      homework++
      const past = due < today
      for (const s of kids) {
        if (rand() > (past ? 0.85 : 0.3)) continue
        const submittedAt = new Date(`${addDays(due, -between(0, 4))}T${pad(between(16, 22))}:${pad(between(0, 59))}:00+05:30`)
        const late = past && rand() < 0.1
        await Submission.create({
          assignment: a._id, student: s._id, text: pickOne(['Done, please check.', 'Submitted the solutions.', 'Answers attached in the link.', 'Completed all questions.']),
          link: `https://drive.google.com/file/d/${crypto.randomBytes(12).toString('hex')}`, submittedAt: late ? new Date(submittedAt.getTime() + 2 * 86400000) : submittedAt, late,
          ...(past ? { status: 'graded', marks: between(9, 20), feedback: pickOne(['Good work.', 'Neat and correct.', 'Show the steps clearly.', 'Revise the last two questions.', 'Excellent!']), gradedBy: staffName[String(b.classTeacher)] || 'Teacher', gradedAt: new Date(`${addDays(due, 2)}T12:00:00+05:30`) } : {}),
        })
        submissions++
      }
    }
  }
  counts.homework = `${homework} (${submissions} submissions)`

  // 4. Online tests for classes that had none, with attempts.
  const byName = (part) => batches.find((b) => b.name.includes(part))
  const tests = [[byName('B.Sc'), 'Programming in C'], [byName('BCA'), 'DBMS'], [byName('Spoken'), 'Spoken English'], [byName('Class 10'), 'Science']].filter(([b]) => b)
  let attempts = 0
  for (const [b, subject] of tests) {
    const questions = TEST_BANK[subject].map(([q, options, answer, explanation]) => ({ q, options, answer, explanation, marks: 4 }))
    const startAt = new Date(`${addDays(today, -between(4, 9))}T09:00:00+05:30`)
    const test = await Test.create({ title: `${subject} - Weekly Test`, batch: b._id, subject, topic: 'Weekly revision', durationMin: 15, negativeMarks: 1, questions, status: 'published', startAt })
    for (const s of students.filter((x) => String(x.batch) === String(b._id))) {
      if (rand() < 0.25) continue
      const answers = questions.map((q) => (rand() < 0.68 ? q.answer : rand() < 0.3 ? -1 : (q.answer + 1) % 4))
      const correct = answers.filter((a, i) => a === questions[i].answer).length
      const wrong = answers.filter((a, i) => a !== -1 && a !== questions[i].answer).length
      const startedAt = new Date(startAt.getTime() + between(1, 48) * 3600000)
      await Attempt.create({ test: test._id, student: s._id, answers, correct, wrong, score: correct * 4 - wrong, total: questions.length * 4, startedAt, submittedAt: new Date(startedAt.getTime() + between(6, 14) * 60000) })
      attempts++
    }
  }
  counts.tests = `${tests.length} (${attempts} attempts)`

  // 5. Study material where classes had little.
  const mats = [
    [byName('B.Sc'), 'Discrete Mathematics', 'Sets, relations & functions - notes', 'notes', null, 'Unit 1 notes with solved examples.'],
    [byName('B.Sc'), 'Digital Electronics', 'Logic gates - simulator', 'link', 'https://www.falstad.com/circuit/', 'Try every gate and the half adder.'],
    [byName('Spoken'), 'Grammar', 'Tenses chart', 'notes', null, 'All 12 tenses with examples.'],
    [byName('Spoken'), 'Spoken English', 'Group discussion tips - video', 'video', 'https://www.youtube.com/results?search_query=group+discussion+tips', 'Watch before Friday\'s GD practice.'],
    [byName('BCA'), 'Web Technology', 'HTML & CSS cheat sheet', 'notes', null, 'Tags, selectors and flexbox on one page.'],
    [byName('NEET'), 'Physics', 'Ray optics - formula sheet', 'notes', null, 'All mirror and lens formulas with sign conventions.'],
  ].filter(([b]) => b)
  await Material.insertMany(mats.map(([b, subject, title, kind, url, description]) => ({ batch: b._id, subject, title, kind, url: url || undefined, description, createdAt: new Date(`${addDays(today, -between(5, 40))}T11:00:00+05:30`) })))
  counts.material = mats.length

  // 6. Notices and doubts from November.
  const nov = (day) => new Date(`${monthOf(today, 1)}-${pad(day)}T10:30:00+05:30`)
  const notices = [
    ['Diwali vacation', 'The campus stays closed for Diwali. Classes resume after the break. Happy Diwali to all families!', 'all', 3],
    ['Parent-teacher meeting', 'PTM for all school classes on Saturday, 10 am to 1 pm. Report cards of the mid-term will be discussed.', 'parents', 14],
    ['Winter uniform', 'Winter uniform (navy blazer and sweater) is compulsory from 1 December.', 'students', 24],
    ['Staff meeting', 'All teaching staff: meeting in the conference room on Friday at 3:30 pm about the end-term schedule.', 'staff', 27],
  ]
  await Notice.insertMany(notices.map(([title, body, audience, day]) => ({ title, body, audience, createdBy: 'Admin', createdAt: nov(day), updatedAt: nov(day) })))
  counts.notices = notices.length
  const doubtList = [
    [byName('Class 10'), 'Mathematics', 'Quadratic equation me discriminant negative ho to roots kya hote hain?', 'If D < 0 there are no real roots; the roots are complex (imaginary).', 6],
    [byName('B.Sc'), 'Programming in C', 'Why does scanf need & for int but not for a string?', 'A string (char array) name already gives the address of its first element.', 12],
    [byName('BCA'), 'Java Programming', 'Difference between an abstract class and an interface?', null, 19],
    [byName('Spoken'), 'Grammar', 'When do we use "since" and when "for"?', '"Since" + a point in time (since 2020); "for" + a length of time (for 3 years).', 22],
  ].filter(([b]) => b)
  const docs = []
  for (const [b, subject, question, answer, day] of doubtList) {
    const s = students.find((x) => String(x.batch) === String(b._id))
    if (s) docs.push({ student: s._id, batch: b._id, subject, question, status: answer ? 'answered' : 'open', ...(answer ? { teacherAnswer: answer, answeredBy: staffName[String(b.classTeacher)] || 'Teacher' } : {}), createdAt: nov(day), updatedAt: nov(day) })
  }
  if (docs.length) await Doubt.insertMany(docs)
  counts.doubts = docs.length
  return Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')
}

/* ── Seminars & live classes ── */

async function seedSeminars(today) {
  const batches = await Batch.find().lean()
  const byName = (part) => batches.find((b) => b.name.includes(part))
  const students = await Student.find({ status: 'active' }, 'name batch').lean()
  const meet = () => `https://meet.google.com/${crypto.randomBytes(2).toString('hex').slice(0, 3)}-${crypto.randomBytes(3).toString('hex').slice(0, 4)}-${crypto.randomBytes(2).toString('hex').slice(0, 3)}`
  const list = [
    { title: 'Career guidance after Class 12', speaker: 'Dr. Neha Sharma, Career Counsellor', description: 'Engineering, medicine, commerce, design and government jobs: what to choose and how to prepare. Q&A at the end.', date: addDays(today, 6), start: '11:00', durationMin: 90, audience: 'all', wing: 'school', mode: 'offline', venue: 'Main auditorium' },
    { title: 'JEE Main 2027: last 60 days strategy', speaker: 'Rakesh Sharma', description: 'Revision plan, mock test analysis and time management for the paper.', date: addDays(today, 3), start: '18:00', durationMin: 60, audience: 'students', batches: [byName('JEE')?._id], mode: 'link', joinUrl: meet() },
    { title: 'Handling exam stress - session for parents', speaker: 'Ms. Kavita Nair, School Counsellor', description: 'How to support your child before the half-yearly exams.', date: addDays(today, 9), start: '17:30', durationMin: 45, audience: 'parents', mode: 'link', joinUrl: meet() },
    { title: 'Cyber safety & social media', speaker: 'Inspector Ajay Rathore, Jaipur Cyber Cell', description: 'Online frauds, safe passwords and what to do if something goes wrong.', date: addDays(today, -8), start: '12:00', durationMin: 60, audience: 'all', mode: 'link', joinUrl: meet(), recordingUrl: 'https://www.youtube.com/results?search_query=cyber+safety+for+students' },
    { title: 'Python for beginners - live workshop', speaker: 'Prof. Anil Gupta', description: 'Hands-on: variables, loops and a mini project. Keep a laptop ready.', date: addDays(today, 12), start: '15:00', durationMin: 120, audience: 'students', batches: [byName('B.Sc')?._id, byName('BCA')?._id].filter(Boolean), mode: 'link', joinUrl: meet() },
  ]
  let n = 0
  for (const s of list) {
    const ids = (s.batches || []).filter(Boolean)
    const wing = ids.length ? (batches.find((b) => String(b._id) === String(ids[0]))?.type || null) : s.wing || null
    const wingOf = (x) => batches.find((b) => String(b._id) === String(x.batch))?.type
    const pool = students.filter((x) => (ids.length ? ids.some((id) => String(id) === String(x.batch)) : !wing || wingOf(x) === wing))
    const registrations = pool.filter(() => rand() < 0.45).map((x) => ({ student: x._id, name: x.name, at: new Date(Date.now() - between(1, 5) * 86400000) }))
    await Seminar.create({ ...s, batches: ids, wing, registrations: s.audience === 'parents' ? registrations.slice(0, 6) : registrations, createdBy: 'Admin' })
    n++
  }
  return `${n} seminars`
}

/* ── Student profiles: parents, blood group, emergency contact ── */

const MOTHER_NAMES = ['Sunita', 'Anita', 'Kavita', 'Rekha', 'Pooja', 'Neha', 'Meena', 'Seema', 'Ritu', 'Geeta', 'Shalini', 'Priya', 'Asha', 'Usha', 'Nisha']
async function seedProfiles() {
  const students = await Student.find({})
  let filled = 0
  for (const s of students) {
    const surname = s.name.split(' ').slice(-1)[0]
    const first = (s.guardianName || '').split(' ')[0].toLowerCase()
    const set = {
      guardianRelation: s.guardianRelation || 'Father',
      fatherName: s.fatherName || s.guardianName,
      motherName: s.motherName || `${pickOne(MOTHER_NAMES)} ${surname}`,
      guardianOccupation: s.guardianOccupation || pickOne(['Business', 'Government service', 'Private job', 'Teacher', 'Doctor', 'Engineer', 'Farmer', 'Shopkeeper', 'Bank employee', 'Army']),
      emergencyPhone: s.emergencyPhone || phone(),
      bloodGroup: s.bloodGroup || pickOne(['A+', 'B+', 'B+', 'O+', 'O+', 'AB+', 'A-', 'O-']),
      guardianEmail: s.guardianEmail || (first ? `${first}.${surname.toLowerCase()}@mail.local` : undefined),
      dob: s.dob || `20${pad(between(8, 11))}-${pad(between(1, 12))}-${pad(between(1, 28))}`,
      email: s.email || `${s.name.split(' ')[0].toLowerCase()}.${surname.toLowerCase()}${between(1, 99)}@mail.local`,
      address: s.address || pickOne(['Vaishali Nagar, Jaipur', 'Malviya Nagar, Jaipur', 'Mansarovar, Jaipur', 'Raja Park, Jaipur']),
    }
    await Student.updateOne({ _id: s._id }, { $set: set })
    filled++
  }
  return `${filled} student profiles completed`
}

/* ── Test data from the end-to-end test run, made to look like real records ── */

async function tidyTestData() {
  const n = {}
  const rename = async (Model, filter, update, key) => { n[key] = (await Model.updateMany(filter, update)).modifiedCount }
  const titles = ['Annual sports day practice', 'Library books return reminder']
  for (const [i, doc] of (await Notice.find({ title: 'E2E notice' })).entries()) {
    doc.title = titles[i % titles.length]
    doc.body = i % 2 ? 'Please return all library books issued before November by Saturday.' : 'Sports day practice starts Monday at 7:30 am on the main ground. Students in house teams must attend.'
    await doc.save()
  }
  await rename(LeaveRequest, { reason: 'E2E test leave' }, { $set: { reason: 'Not feeling well, going to the doctor.' } }, 'leave')
  await rename(Doubt, { question: /^E2E:/ }, { $set: { question: 'What is photosynthesis? Please explain in short.' } }, 'doubts')
  await rename(FinanceEntry, { note: 'E2E expense' }, { $set: { note: 'Printer cartridges for the office', party: 'Gupta Stationers' } }, 'finance')
  for (const p of await Payment.find({ reference: /^E2E/ })) await Payment.updateOne({ _id: p._id }, { $set: { reference: `UPI${between(100000000, 999999999)}` } })
  await rename(Test, { title: 'E2E quick test' }, { $set: { title: 'General knowledge quick quiz' } }, 'tests')
  await rename(Lead, { name: 'E2E Test Lead' }, { $set: { name: 'Aarav Bansal' } }, 'leads')
  await rename(Student, { name: 'E2E Test Lead' }, { $set: { name: 'Aarav Bansal', guardianName: 'Sunil Bansal', fatherName: 'Sunil Bansal', dob: '2011-03-14', address: 'Vaishali Nagar, Jaipur', email: 'aarav.bansal@mail.local' } }, 'students')
  await rename(User, { name: 'E2E Test Lead' }, { $set: { name: 'Aarav Bansal' } }, 'student login')
  await rename(User, { name: 'E2E Guardian' }, { $set: { name: 'Sunil Bansal' } }, 'parent login')
  await BiometricDevice.deleteMany({ serialNo: /^E2ETEST/ })
  await User.updateMany({ loginId: 'teacher@campus.local' }, { $unset: { resetRequestedAt: 1 } })
  return Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing to tidy'
}

/* ── Notices, doubts, enquiries, material, tests, leave ── */

const QUIZ = {
  Chemistry: [
    ['The hybridisation of carbon in ethyne is:', ['sp³', 'sp²', 'sp', 'dsp²'], 2, 'Each carbon forms two σ bonds (linear), so sp.'],
    ['Which has the highest electronegativity?', ['Oxygen', 'Fluorine', 'Chlorine', 'Nitrogen'], 1, 'Fluorine: 4.0 on the Pauling scale.'],
    ['pH of a 0.001 M HCl solution is:', ['1', '2', '3', '11'], 2, '[H⁺] = 10⁻³, so pH = 3.'],
    ['Avogadro number is:', ['6.022 × 10²³', '6.022 × 10²²', '3.011 × 10²³', '1.6 × 10⁻¹⁹'], 0, 'Particles in one mole.'],
    ['Which is an example of a Lewis acid?', ['NH₃', 'BF₃', 'H₂O', 'OH⁻'], 1, 'BF₃ accepts an electron pair.'],
  ],
  Biology: [
    ['Powerhouse of the cell is:', ['Nucleus', 'Ribosome', 'Mitochondria', 'Golgi body'], 2, 'Mitochondria make ATP.'],
    ['DNA replication is:', ['Conservative', 'Semi-conservative', 'Dispersive', 'Random'], 1, 'Meselson-Stahl experiment.'],
    ['Which blood group is the universal donor?', ['A', 'B', 'AB', 'O negative'], 3, 'No A/B antigens and Rh negative.'],
    ['Photosynthesis takes place in:', ['Chloroplast', 'Mitochondria', 'Vacuole', 'Nucleus'], 0, 'Chlorophyll is in the chloroplast.'],
    ['Number of chromosomes in a human somatic cell:', ['23', '44', '46', '48'], 2, '23 pairs.'],
  ],
  Mathematics: [
    ['The derivative of sin x is:', ['cos x', '−cos x', 'sin x', 'tan x'], 0, 'd/dx sin x = cos x.'],
    ['∫ 1/x dx equals:', ['x', 'ln|x| + C', '1/x² + C', 'e^x + C'], 1, 'Standard integral.'],
    ['If log₂ 8 = x, then x is:', ['2', '3', '4', '8'], 1, '2³ = 8.'],
    ['Sum of the first n natural numbers:', ['n²', 'n(n+1)/2', 'n(n−1)/2', '2n'], 1, 'Gauss formula.'],
    ['The value of i² is:', ['1', '−1', 'i', '0'], 1, 'By definition.'],
  ],
}

async function seedGeneral(today) {
  const batches = await Batch.find().sort({ name: 1 }).lean()
  const byName = (part) => batches.find((b) => b.name.includes(part))
  const students = await Student.find({ status: 'active' }).sort({ admissionNo: 1 }).lean()
  const inBatch = (b) => students.filter((s) => String(s.batch) === String(b?._id))
  const counts = {}

  const notices = [
    ['Half Yearly date sheet released', 'The Half Yearly Examination date sheet is on the portal. Admit cards are released; students with pending fees should clear dues to download them.', 'students', null, true],
    ['Winter uniform from 1 December', 'Students must wear the winter uniform (navy blazer / sweater) from 1 December. Available at the school store.', 'students', 'Class 10'],
    ['Fee reminder: third instalment', 'The third instalment is due on the 10th. A late fee of ₹50 per day applies after the due date. Pay online from the parent portal.', 'parents'],
    ['Annual Sports Day', 'Sports Day on 12 December. Parents are invited for the prize distribution at 3 PM. Students report at 7:30 AM in house T-shirts.', 'all'],
    ['Library week', 'Library week from Monday: book fair, reading challenge and a quiz. Overdue books must be returned this week without a fine.', 'all'],
    ['JEE Main registration', 'JEE Main Session 1 registration is open. Bring your Aadhaar, photo and signature to the coaching office for help with the form.', 'students', 'JEE'],
    ['NEET test series schedule', 'Full-length NEET tests every Sunday, 9 AM - 12:20 PM. The analysis class is on Monday at 5 PM.', 'students', 'NEET'],
    ['Industrial visit consent form', 'BCA and B.Sc CS students: submit the signed consent form for the Infosys visit by Friday.', 'students', 'BCA'],
    ['Staff: invigilation duty chart', 'The invigilation duty chart for the Half Yearly exams is on the notice board and in Exam Scheduling. Report 20 minutes early.', 'staff'],
    ['Payslips for last month', 'Last month\'s payslips are approved and visible under My Payslips. Salaries are credited on the 1st.', 'staff'],
  ]
  await Notice.insertMany(notices.map(([title, body, audience, batch, pinned]) => ({ title, body, audience, batch: batch ? byName(batch)?._id : undefined, pinned: !!pinned, createdBy: 'Admin' })))
  counts.notices = notices.length

  const doubts = []
  const ask = (b, k, subject, question, answer) => {
    const s = inBatch(b)[k]
    if (s) doubts.push({ student: s._id, batch: b._id, subject, question, status: answer ? 'answered' : 'open', ...(answer ? { teacherAnswer: answer, answeredBy: 'Rakesh Sharma' } : {}) })
  }
  const neet = byName('NEET')
  const jee = byName('JEE')
  const c10 = byName('Class 10')
  const bca = byName('BCA')
  if (neet) {
    ask(neet, 0, 'Biology', 'Mitosis aur meiosis me main difference kya hai? Short me batao.', 'Mitosis: 1 division, 2 identical diploid cells (growth). Meiosis: 2 divisions, 4 haploid cells with crossing over (gametes).')
    ask(neet, 2, 'Chemistry', 'Why is the boiling point of H₂O higher than H₂S?')
  }
  if (jee) {
    ask(jee, 3, 'Physics', 'In a banked road, why is friction sometimes up the slope and sometimes down?')
    ask(jee, 4, 'Mathematics', 'Integration by parts me ILATE rule kab fail hota hai?', 'ILATE is only a guide. If the chosen u makes the integral harder, swap — e.g. ∫eˣ sin x dx needs parts twice.')
  }
  if (c10) ask(c10, 1, 'Science', 'Ohm\'s law graph me slope kya represent karta hai?')
  if (bca) ask(bca, 0, 'DBMS', 'What is the difference between a primary key and a unique key?', 'A primary key is unique and NOT NULL, one per table. A unique key allows one NULL and a table can have several.')
  if (doubts.length) await Doubt.insertMany(doubts)
  counts.doubts = doubts.length

  const LEADS = [
    ['Aarushi Bansal', 'NEET 2027 - Achiever', 'coaching', 'website', 'new', 0], ['Mohit Saini', 'JEE 2027 - Target', 'coaching', 'ads', 'contacted', 1],
    ['Nandini Goyal', 'Class 11 Science', 'school', 'referral', 'visited', 2], ['Faizan Ali', 'BCA', 'college', 'social', 'demo', 0],
    ['Ritesh Kumawat', 'B.Sc CS', 'college', 'walkin', 'new', -1], ['Shruti Pareek', 'Spoken English', 'coaching', 'call', 'contacted', 3],
    ['Abhinav Rathore', 'JEE 2027 - Target', 'coaching', 'referral', 'converted', null], ['Komal Sharma', 'Class 9', 'school', 'website', 'new', 0],
    ['Yuvraj Shekhawat', 'NEET 2027 - Achiever', 'coaching', 'ads', 'lost', null], ['Divya Khandelwal', 'Class 11 Commerce', 'school', 'walkin', 'visited', -2],
    ['Arpit Jangid', 'BCA', 'college', 'website', 'contacted', 4], ['Sakshi Vyas', 'Spoken English', 'coaching', 'social', 'demo', 1],
    ['Lakshya Choudhary', 'JEE 2027 - Target', 'coaching', 'call', 'new', 0], ['Tanisha Arora', 'Class 6', 'school', 'referral', 'contacted', 2],
    ['Varun Bhardwaj', 'B.Sc CS', 'college', 'ads', 'demo', -1], ['Pihu Malhotra', 'NEET 2027 - Achiever', 'coaching', 'walkin', 'visited', 0],
  ]
  await Lead.insertMany(LEADS.map(([name, course, type, source, status, follow], i) => ({
    name, phone: phone(), email: i % 2 ? `${name.split(' ')[0].toLowerCase()}@mail.local` : undefined, course, type, source, status, score: between(20, 95),
    nextFollowUp: follow == null ? undefined : addDays(today, follow),
    notes: { demo: 'Attended the demo class; asked about scholarship test.', visited: 'Visited with parents, liked the labs.', lost: 'Joined another institute (fees).', converted: 'Admission done.' }[status] || '',
    followUps: status === 'new' ? [] : [{ note: pickOne(['Called, shared the brochure on WhatsApp.', 'Explained the fee structure and instalments.', 'Invited for the Sunday demo class.']), at: new Date(Date.now() - between(1, 6) * 86400000), by: 'Shalini Mehta' }],
    createdAt: new Date(Date.now() - between(1, 30) * 86400000),
  })))
  counts.leads = LEADS.length

  const mats = [
    [c10, 'Science', 'Electricity - Chapter 12 notes', 'notes', 'https://ncert.nic.in/textbook.php?jesc1=12-13', 'Ohm\'s law, resistance in series and parallel, heating effect.'],
    [c10, 'Social Science', 'Nationalism in India - mind map', 'notes', null, 'One-page mind map for quick revision.'],
    [c10, 'Mathematics', 'Trigonometry worksheet', 'assignment', null, '20 questions on identities. Submit in class.', 5],
    [byName('Class 12'), 'Chemistry', 'Electrochemistry - video lecture', 'video', 'https://www.youtube.com/results?search_query=electrochemistry+class+12', '50 min recorded lecture.'],
    [byName('Class 12'), 'Physics', 'Previous year board papers (5 years)', 'link', 'https://cbseacademic.nic.in/', 'Solve at least two before the Half Yearly.'],
    [bca, 'Java Programming', 'OOP lab programs', 'assignment', null, 'Programs 1-8 from the lab manual with output screenshots.', 7],
    [byName('B.Sc'), 'Programming in C', 'Pointers explained', 'video', 'https://www.youtube.com/results?search_query=pointers+in+c', 'Watch before Thursday\'s lab.'],
    [neet, 'Biology', 'Human Physiology - NCERT line by line', 'notes', null, 'Highlighted NCERT lines asked in NEET 2018-2025.'],
    [jee, 'Chemistry', 'Mole concept - DPP 7', 'assignment', null, 'Daily practice problems, 15 questions.', 2],
    [byName('Spoken'), 'Spoken English', '100 daily-use sentences', 'notes', null, 'Practise aloud, 10 a day.'],
  ].filter(([b]) => b)
  await Material.insertMany(mats.map(([b, subject, title, kind, url, description, due]) => ({ batch: b._id, subject, title, kind, url: url || undefined, description, dueDate: due ? addDays(today, due) : undefined })))
  counts.material = mats.length

  // Online tests: one each for NEET (Biology, Chemistry) and JEE (Mathematics), with attempts.
  let attempts = 0
  const tests = [[neet, 'Biology', 'Biology - Cell & Genetics (Weekly Test)', 'published'], [neet, 'Chemistry', 'Chemistry - Basic Concepts (Weekly Test)', 'published'], [jee, 'Mathematics', 'Maths - Calculus Quick Quiz', 'published'], [byName('Class 12'), 'Chemistry', 'Chemistry - Practice Set (draft)', 'draft']].filter(([b]) => b)
  for (const [b, subject, title, status] of tests) {
    const questions = QUIZ[subject].map(([q, options, answer, explanation]) => ({ q, options, answer, explanation, marks: 4 }))
    const test = await Test.create({ title, batch: b._id, subject, topic: title.split(' - ')[1]?.split(' (')[0], durationMin: 15, negativeMarks: 1, questions, status, startAt: status === 'published' ? new Date(Date.now() - 3 * 86400000) : undefined })
    if (status !== 'published') continue
    for (const s of inBatch(b).slice(0, 7)) {
      if (rand() < 0.2) continue
      const answers = questions.map((q) => (rand() < 0.65 ? q.answer : rand() < 0.3 ? -1 : (q.answer + 1) % 4))
      const correct = answers.filter((a, i) => a === questions[i].answer).length
      const wrong = answers.filter((a, i) => a !== -1 && a !== questions[i].answer).length
      const startedAt = new Date(Date.now() - between(1, 3) * 86400000)
      await Attempt.create({ test: test._id, student: s._id, answers, correct, wrong, score: correct * 4 - wrong, total: questions.length * 4, startedAt, submittedAt: new Date(startedAt.getTime() + between(6, 14) * 60000) })
      attempts++
    }
  }
  counts.tests = `${tests.length} (${attempts} attempts)`

  // Leave applications from parents.
  const leaves = []
  const leave = (b, k, from, to, reason, status) => {
    const s = inBatch(b)[k]
    if (s) leaves.push({ student: s._id, batch: s.batch, from, to, reason, status, requestedByName: s.guardianName, requestedByRole: 'parent', ...(status !== 'pending' ? { reviewedBy: 'Class Teacher', reviewedAt: new Date() } : {}) })
  }
  if (c10) leave(c10, 4, addDays(today, 2), addDays(today, 3), 'Family wedding in Ajmer.', 'pending')
  if (byName('Class 12')) leave(byName('Class 12'), 2, addDays(today, -6), addDays(today, -5), 'Fever, doctor advised rest. Medical certificate attached.', 'approved')
  if (neet) leave(neet, 5, addDays(today, 1), addDays(today, 1), 'Board practical exam at school.', 'pending')
  if (bca) leave(bca, 3, addDays(today, -12), addDays(today, -10), 'Going home for a family function.', 'rejected')
  const saved = leaves.length ? await LeaveRequest.insertMany(leaves) : []
  for (const l of saved) if (l.status === 'approved') await applyLeaveToAttendance(l)
  counts.leave = saved.length

  return Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')
}

export async function seedMoreDemo() {
  const today = ymd()
  if (!(await Setting.exists({}))) return
  await once('calendar', () => seedCalendar(today))
  await once('date-sheets', () => seedDateSheets(today))
  await once('library', () => seedLibrary(today))
  await once('transport', () => seedTransport(today))
  await once('payroll', () => seedPayroll(today))
  await once('finance', () => seedFinance(today))
  await once('biometric', () => seedBiometric(today))
  await once('general', () => seedGeneral(today))
  await once('staff-history', () => seedStaffHistory(today))
  await once('recent-activity', () => seedRecentActivity(today))
  await once('profiles', () => seedProfiles())
  await once('tidy-e2e', () => tidyTestData())
  await once('seminars', () => seedSeminars(today))
  // Every run: attendance, staff punches and today's bus runs up to today.
  await catchUpDemo(today)
}

// CLI: `npm run seed:more` adds the demo data to the database in MONGODB_URI.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 })
  await seedMoreDemo()
  await mongoose.disconnect()
  console.log('[seed-more] Done.')
}
