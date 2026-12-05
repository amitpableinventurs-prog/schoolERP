import mongoose from 'mongoose'
import { defineModel, modelOf } from './tenancy.js'

const { Schema } = mongoose

// Desktop sync: deletes of synced records are remembered as tombstones so the other
// side (central server / desktop app) can replay them.
const NOT_TRACKED = ['ActivityLog', 'AutomationRule', 'Outbox', 'AutomationLog', 'SyncTombstone', 'SyncState', 'VehicleLocation', 'VehiclePing', 'StoredFile', 'SigningKey', 'BiometricDevice', 'FaceProfile', 'PhoneCredential']

async function recordDeletes(Model, ids) {
  if (!ids?.length) return
  const deletedAt = new Date()
  await modelOf('SyncTombstone', Model.db).bulkWrite(ids.map((docId) => ({
    updateOne: { filter: { model: Model.modelName, docId }, update: { $set: { deletedAt } }, upsert: true },
  })))
}

function trackDeletes(schema) {
  schema.pre('deleteMany', async function () {
    this._deletedIds = await this.model.distinct('_id', this.getFilter())
  })
  schema.pre('deleteOne', { query: true, document: false }, async function () {
    const doc = await this.model.findOne(this.getFilter(), '_id').lean()
    this._deletedIds = doc ? [doc._id] : []
  })
  schema.post(['deleteMany', 'deleteOne'], { query: true, document: false }, async function () {
    await recordDeletes(this.model, this._deletedIds)
  })
  schema.post('findOneAndDelete', async function (doc) {
    if (doc) await recordDeletes(this.model, [doc._id])
  })
  schema.post('deleteOne', { document: true, query: false }, async function () {
    await recordDeletes(this.constructor, [this._id])
  })
}

// Models resolve to the database of the current tenant (see tenancy.js).
const model = (name, schema) => defineModel(name, NOT_TRACKED.includes(name) ? schema : schema.plugin(trackDeletes))
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name })
const opts = { timestamps: true }

export const ROLES = ['superadmin', 'admin', 'teacher', 'accountant', 'counsellor', 'student', 'parent']
export const INSTITUTION_TYPES = ['school', 'college', 'coaching']
// Staff and admins can be limited to some wings (school / college / coaching).
// No wings = the whole institute. The super admin always sees everything.
const wingsField = { type: [{ type: String, enum: INSTITUTION_TYPES }], default: undefined }

export const User = model('User', new Schema({
  name: { type: String, required: true, trim: true },
  // Staff log in with their email, students with their admission number,
  // parents with the guardian mobile number saved on their children's records.
  loginId: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, required: true },
  staff: ref('Staff'),
  student: ref('Student'),
  children: [ref('Student')], // parent accounts: one login for all siblings
  wings: wingsField,
  createdBy: ref('User'),
  active: { type: Boolean, default: true },
  lastLoginAt: Date,
  // Forgot password: hash of the emailed one-time token, or a request for the office.
  resetTokenHash: String,
  resetTokenExpires: Date,
  resetRequestedAt: Date,
}, opts))

export const Setting = model('Setting', new Schema({
  instituteName: { type: String, default: 'Smart Vidya Campus' },
  tagline: { type: String, default: 'School • College • Coaching' },
  phone: String,
  email: String,
  address: String,
  academicYear: { type: String, default: '2026-27' },
  attendanceThreshold: { type: Number, default: 75 },
  passPercent: { type: Number, default: 35 },
  logo: ref('StoredFile'), // printed on receipts, report cards and other documents
  libraryLoanDays: { type: Number, default: 14 },
  libraryFinePerDay: { type: Number, default: 2 },
  libraryMaxBooks: { type: Number, default: 3 },
  // Signature images printed on certificates, matched to a template's signatory titles.
  signatures: [new Schema({ title: { type: String, trim: true }, name: { type: String, trim: true }, image: ref('StoredFile') }, { _id: false })],
  seal: ref('StoredFile'), // round institute stamp printed beside the last signature
  // Biometric attendance rules (shifts, late / half day, campus locations…); defaults in biometric.js.
  biometric: Schema.Types.Mixed,
  // Zoom Server-to-Server OAuth app for seminars (zoom.js); the secret is never sent to the browser.
  zoom: new Schema({ accountId: String, clientId: String, clientSecret: String, hostEmail: String }, { _id: false }),
  // WhatsApp Business Cloud API (whatsapp.js); the token and app secret never reach the browser.
  whatsapp: new Schema({
    phoneNumberId: String, wabaId: String, accessToken: String,
    template: String, templateLang: String, templateVars: Number, // approved template the messages go out in
    autoSend: Boolean, // send what the daily rules queue without anyone pressing Send
    verifyToken: String, appSecret: String, // webhook for delivery receipts
  }, { _id: false }),
  migrations: [String], // one-time data migrations already applied
}, opts))

export const Staff = model('Staff', new Schema({
  name: { type: String, required: true, trim: true },
  designation: { type: String, default: 'Teacher' },
  department: String,
  subjects: [String],
  phone: String,
  email: { type: String, lowercase: true, trim: true },
  salary: { type: Number, default: 0 },
  joiningDate: String,
  wings: wingsField,
  status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  // Biometric attendance: user ID on the fingerprint / face machine, shift, and whether
  // phone punches count outside the campus (drivers, field staff).
  bioId: { type: String, trim: true },
  shift: String,
  punchAnywhere: { type: Boolean, default: false },
}, opts).index({ bioId: 1 }, { unique: true, partialFilterExpression: { bioId: { $type: 'string' } } }))

export const Batch = model('Batch', new Schema({
  name: { type: String, required: true, trim: true },
  type: { type: String, enum: INSTITUTION_TYPES, required: true },
  program: String, // e.g. "Class 10", "B.Sc Computer Science", "JEE Main + Advanced"
  section: String,
  academicYear: String,
  subjects: [String],
  classTeacher: ref('Staff'),
  room: String,
  timing: String,
  capacity: { type: Number, default: 40 },
  fee: { type: Number, default: 0 }, // total fee for the year / course
  installments: { type: Number, default: 1 },
  status: { type: String, enum: ['active', 'completed'], default: 'active' },
}, opts))

export const Student = model('Student', new Schema({
  admissionNo: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true, trim: true },
  gender: { type: String, enum: ['male', 'female', 'other'], default: 'male' },
  dob: String,
  phone: String,
  email: { type: String, lowercase: true, trim: true },
  guardianName: String,
  guardianPhone: String, // also the parent portal login
  guardianRelation: String, // Father / Mother / Guardian…
  guardianEmail: { type: String, lowercase: true, trim: true },
  guardianOccupation: String,
  fatherName: String,
  motherName: String,
  emergencyPhone: String,
  bloodGroup: String,
  photo: ref('StoredFile'),
  address: String,
  batch: { ...ref('Batch'), required: true },
  rollNo: Number,
  admissionDate: String,
  status: { type: String, enum: ['active', 'inactive', 'passed', 'dropped'], default: 'active' },
  notes: String,
  bioId: { type: String, trim: true }, // user ID on the fingerprint / face machine
}, opts).index({ bioId: 1 }, { unique: true, partialFilterExpression: { bioId: { $type: 'string' } } }))

export const Attendance = model('Attendance', new Schema({
  student: { ...ref('Student'), required: true },
  batch: { ...ref('Batch'), required: true },
  date: { type: String, required: true },
  status: { type: String, enum: ['P', 'A', 'L'], required: true }, // present, absent, leave
  source: { type: String, enum: ['biometric'] }, // set when a punch marked it (empty = by hand)
  inTime: String, // HH:MM of the first biometric punch that day
}, opts).index({ student: 1, date: 1 }, { unique: true }).index({ batch: 1, date: 1 }))

export const FeeInstallment = model('FeeInstallment', new Schema({
  student: { ...ref('Student'), required: true },
  batch: ref('Batch'),
  title: { type: String, required: true },
  amount: { type: Number, required: true },
  paid: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  dueDate: { type: String, required: true },
}, opts).index({ student: 1, dueDate: 1 }))

export const Payment = model('Payment', new Schema({
  student: { ...ref('Student'), required: true },
  installment: ref('FeeInstallment'),
  amount: { type: Number, required: true },
  mode: { type: String, enum: ['cash', 'upi', 'card', 'bank', 'cheque'], default: 'cash' },
  receiptNo: { type: String, unique: true },
  paidOn: { type: String, required: true },
  reference: String,
  note: String,
  collectedBy: ref('User'),
}, opts))

// Bands are matched from the highest `min` down; `point` is the grade point for GPA/CGPA.
export const GradeScale = model('GradeScale', new Schema({
  name: { type: String, required: true, trim: true },
  appliesTo: [{ type: String, enum: INSTITUTION_TYPES }], // default scale for these wings
  passPercent: { type: Number, default: 33 },
  bands: [{ min: Number, grade: String, point: Number, remark: String, _id: false }],
}, opts))

export const Exam = model('Exam', new Schema({
  name: { type: String, required: true },
  batch: { ...ref('Batch'), required: true },
  type: { type: String, enum: ['unit', 'mid', 'final', 'mock'], default: 'unit' },
  term: String, // e.g. "Term 1", "Semester 3"
  date: String, // first paper's date (kept in sync with the schedule)
  gradeScale: ref('GradeScale'),
  // Each subject is one paper of the date sheet.
  subjects: [{
    name: String,
    maxMarks: { type: Number, default: 100 },
    passMarks: Number, // empty = the grade scale's pass %
    date: String,
    start: String,
    end: String,
    room: String,
    invigilator: ref('Staff'),
  }],
  instructions: String,
  admitCards: { type: Boolean, default: false }, // released to the student portal
  holdOnDues: { type: Boolean, default: false }, // withhold admit cards while fees are overdue
  admitAllowed: [ref('Student')], // let these students through despite dues
  published: { type: Boolean, default: false },
}, opts))

export const Mark = model('Mark', new Schema({
  exam: { ...ref('Exam'), required: true },
  student: { ...ref('Student'), required: true },
  scores: [{ subject: String, marks: Number, absent: Boolean, _id: false }],
  total: Number,
  max: Number,
  percent: Number,
  grade: String,
  gpa: Number,
  // pending = some papers have no marks yet: no grade or rank until they are entered.
  result: { type: String, enum: ['pass', 'fail', 'absent', 'pending'] },
  failedIn: [String],
  pendingIn: [String], // papers with no marks entered yet
  rank: Number,
  remark: String,
}, opts).index({ exam: 1, student: 1 }, { unique: true }))

const questionSchema = new Schema({
  q: { type: String, required: true },
  options: [String],
  answer: { type: Number, required: true }, // index into options
  explanation: String,
  marks: { type: Number, default: 4 },
}, { _id: false })

export const Test = model('Test', new Schema({
  title: { type: String, required: true },
  batch: { ...ref('Batch'), required: true },
  subject: String,
  topic: String,
  durationMin: { type: Number, default: 30 },
  negativeMarks: { type: Number, default: 0 },
  // Optional window: students can start only between these times.
  startAt: Date,
  endAt: Date,
  questions: [questionSchema],
  status: { type: String, enum: ['draft', 'published', 'closed'], default: 'draft' },
  aiGenerated: { type: Boolean, default: false },
  createdBy: ref('User'),
}, opts))

export const Attempt = model('Attempt', new Schema({
  test: { ...ref('Test'), required: true },
  student: { ...ref('Student'), required: true },
  answers: [Number], // -1 = skipped
  correct: Number,
  wrong: Number,
  score: Number,
  total: Number,
  startedAt: Date,
  submittedAt: Date,
}, opts).index({ test: 1, student: 1 }, { unique: true }))

export const Paper = model('Paper', new Schema({
  title: String,
  batch: ref('Batch'),
  subject: String,
  level: String,
  content: Schema.Types.Mixed,
  createdBy: ref('User'),
}, opts))

export const LEAD_STATUSES = ['new', 'contacted', 'demo', 'visited', 'converted', 'lost']
export const Lead = model('Lead', new Schema({
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true },
  email: String,
  course: String,
  type: { type: String, enum: INSTITUTION_TYPES, default: 'coaching' },
  source: { type: String, enum: ['walkin', 'website', 'referral', 'social', 'ads', 'call', 'other'], default: 'walkin' },
  status: { type: String, enum: LEAD_STATUSES, default: 'new' },
  score: { type: Number, default: 0 },
  nextFollowUp: String,
  assignedTo: ref('User'),
  notes: String,
  followUps: [{ note: String, at: { type: Date, default: Date.now }, by: String }],
  convertedStudent: ref('Student'),
}, opts))

export const TimetableSlot = model('TimetableSlot', new Schema({
  batch: { ...ref('Batch'), required: true },
  day: { type: Number, min: 1, max: 7, required: true }, // 1 = Monday
  start: { type: String, required: true },
  end: { type: String, required: true },
  subject: String,
  teacher: ref('Staff'),
  room: String,
}, opts))

export const Material = model('Material', new Schema({
  batch: ref('Batch'), // empty = all batches
  subject: String,
  title: { type: String, required: true },
  kind: { type: String, enum: ['notes', 'video', 'link', 'assignment'], default: 'notes' },
  url: String,
  description: String,
  dueDate: String,
  createdBy: ref('User'),
  deletedAt: Date,
}, opts))

export const Doubt = model('Doubt', new Schema({
  student: { ...ref('Student'), required: true },
  batch: ref('Batch'),
  subject: String,
  question: { type: String, required: true },
  aiAnswer: String,
  aiError: String,
  teacherAnswer: String,
  answeredBy: String,
  status: { type: String, enum: ['open', 'answered'], default: 'open' },
}, opts))

export const Notice = model('Notice', new Schema({
  title: { type: String, required: true },
  body: { type: String, required: true },
  audience: { type: String, enum: ['all', 'students', 'parents', 'staff'], default: 'all' },
  batch: ref('Batch'),
  pinned: { type: Boolean, default: false },
  createdBy: String,
}, opts))

export const AutomationRule = model('AutomationRule', new Schema({
  key: { type: String, required: true, unique: true },
  name: String,
  description: String,
  enabled: { type: Boolean, default: true },
  hour: { type: Number, default: 9 }, // runs once a day after this hour
  config: { type: Schema.Types.Mixed, default: {} },
  lastRunAt: Date,
  lastRunDate: String,
  lastResult: String,
}, opts))

export const Outbox = model('Outbox', new Schema({
  channel: { type: String, enum: ['whatsapp', 'sms', 'app'], default: 'whatsapp' },
  toName: String,
  phone: String,
  message: { type: String, required: true },
  ruleKey: String,
  wing: { type: String, enum: INSTITUTION_TYPES }, // which wing the message is about
  // Stops the same reminder from being queued twice for the same day/item.
  dedupeKey: { type: String, unique: true, sparse: true },
  status: { type: String, enum: ['pending', 'sent', 'skipped', 'failed'], default: 'pending' },
  sentAt: Date,
  // Sent through the WhatsApp Business API (whatsapp.js) rather than opened in WhatsApp by hand.
  via: { type: String, enum: ['manual', 'api'] },
  waId: { type: String, index: true, sparse: true }, // Meta's message id, matched by delivery receipts
  delivery: { type: String, enum: ['accepted', 'sent', 'delivered', 'read', 'failed'] },
  error: String,
  sendingAt: Date, // claimed by a send in progress
}, opts))

export const AutomationLog = model('AutomationLog', new Schema({
  ruleKey: String,
  ruleName: String,
  queued: Number,
  summary: String,
  trigger: { type: String, enum: ['schedule', 'manual'], default: 'manual' },
}, opts))

/* ── Uploaded files (photos, homework PDFs, banners, logo) ── */

// Kept in MongoDB (not on disk) so uploads survive redeploys of the web server.
export const StoredFile = model('StoredFile', new Schema({
  name: String,
  mime: { type: String, required: true },
  size: Number,
  data: { type: Buffer, required: true },
  purpose: { type: String, enum: ['photo', 'homework', 'assignment', 'banner', 'logo', 'signature', 'other'], default: 'other' },
  public: { type: Boolean, default: false }, // logo and banners: readable without the owner check
  student: ref('Student'), // whose photo / homework it is
  createdBy: ref('User'),
}, opts).index({ createdBy: 1, createdAt: -1 }))

const attachmentSchema = new Schema({ file: ref('StoredFile'), name: String, mime: String, size: Number }, { _id: false })

/* ── LMS ── */

const lessonSchema = new Schema({
  title: { type: String, required: true, trim: true },
  kind: { type: String, enum: ['video', 'reading', 'link', 'quiz'], default: 'video' },
  url: String, // YouTube / Google Drive / any link
  content: String, // notes (markdown) for reading lessons, or a short description
  durationMin: Number,
  questions: [questionSchema], // quiz lessons
})

export const Course = model('Course', new Schema({
  title: { type: String, required: true, trim: true },
  subject: String,
  description: String,
  batches: [ref('Batch')],
  status: { type: String, enum: ['draft', 'published'], default: 'draft' },
  // Lesson ids stay stable across edits, so student progress survives reordering.
  modules: [new Schema({ title: { type: String, required: true, trim: true }, lessons: [lessonSchema] })],
  createdBy: ref('User'),
  teacherName: String,
}, opts))

export const CourseProgress = model('CourseProgress', new Schema({
  student: { ...ref('Student'), required: true },
  course: { ...ref('Course'), required: true },
  completed: [{ lesson: Schema.Types.ObjectId, at: Date, score: Number, total: Number, answers: [Number], _id: false }],
  lastLesson: Schema.Types.ObjectId,
  lastAt: Date,
}, opts).index({ student: 1, course: 1 }, { unique: true }).index({ course: 1 }))

export const Assignment = model('Assignment', new Schema({
  title: { type: String, required: true, trim: true },
  instructions: String,
  batch: { ...ref('Batch'), required: true },
  subject: String,
  course: ref('Course'),
  url: String, // question sheet / reference
  attachments: [attachmentSchema], // question sheet uploaded as a file (PDF / photo)
  dueDate: { type: String, required: true },
  maxMarks: { type: Number, default: 10 },
  allowLate: { type: Boolean, default: true },
  status: { type: String, enum: ['published', 'closed'], default: 'published' },
  createdBy: ref('User'),
  teacherName: String,
}, opts))

export const Submission = model('Submission', new Schema({
  assignment: { ...ref('Assignment'), required: true },
  student: { ...ref('Student'), required: true },
  text: String,
  link: String,
  attachments: [attachmentSchema], // PDFs / photos of the work, uploaded in the portal
  submittedAt: Date,
  late: { type: Boolean, default: false },
  // returned = teacher asked for a resubmission
  status: { type: String, enum: ['submitted', 'graded', 'returned'], default: 'submitted' },
  marks: Number,
  feedback: String,
  gradedBy: String,
  gradedAt: Date,
}, opts).index({ assignment: 1, student: 1 }, { unique: true }).index({ student: 1 }))

/* ── Leave applications (from parents or students) ── */

export const LeaveRequest = model('LeaveRequest', new Schema({
  student: { ...ref('Student'), required: true },
  batch: ref('Batch'),
  from: { type: String, required: true },
  to: { type: String, required: true },
  reason: { type: String, required: true },
  requestedBy: ref('User'),
  requestedByName: String,
  requestedByRole: String,
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
  reviewedBy: String,
  reviewNote: String,
  reviewedAt: Date,
}, opts).index({ student: 1, from: -1 }).index({ status: 1 }))

/* ── Transport (buses, routes, stops, pickup/drop) ── */

export const VEHICLE_TYPES = ['bus', 'van', 'car', 'auto', 'tempo']

export const Vehicle = model('Vehicle', new Schema({
  number: { type: String, required: true, trim: true, uppercase: true }, // registration number
  model: String, // e.g. "Tata LP 912"
  type: { type: String, enum: VEHICLE_TYPES, default: 'bus' },
  capacity: { type: Number, default: 40 },
  driverName: String,
  driverPhone: String,
  driverLicense: String,
  conductorName: String,
  conductorPhone: String,
  insuranceExpiry: String,
  fitnessExpiry: String,
  pucExpiry: String,
  permitExpiry: String,
  gpsDeviceId: String, // IMEI / identifier a GPS tracker or the Traccar Client app sends
  trackingToken: { type: String, index: { unique: true, sparse: true } }, // secret in the driver's tracking link
  wings: wingsField,
  status: { type: String, enum: ['active', 'maintenance', 'retired'], default: 'active' },
  notes: String,
}, opts).index({ number: 1 }, { unique: true }))

const stopSchema = new Schema({
  name: { type: String, required: true, trim: true },
  sequence: { type: Number, default: 0 }, // 0 = school; higher = farther away
  pickupTime: String, // "07:15"
  dropTime: String, // "14:50"
  fee: { type: Number, default: 0 }, // monthly fee from this stop, overrides route default
  landmark: String,
  lat: Number,
  lng: Number,
}, { _id: true })

export const TransportRoute = model('TransportRoute', new Schema({
  name: { type: String, required: true, trim: true },
  code: { type: String, trim: true, uppercase: true },
  vehicle: ref('Vehicle'),
  incharge: ref('Staff'), // teacher/admin responsible for this route
  startTime: String, // when the vehicle leaves the depot
  endTime: String,
  totalKm: { type: Number, default: 0 },
  monthlyFee: { type: Number, default: 0 }, // default when a stop's fee is 0
  stops: [stopSchema],
  wings: wingsField,
  status: { type: String, enum: ['active', 'suspended'], default: 'active' },
  notes: String,
}, opts))

export const TransportAssignment = model('TransportAssignment', new Schema({
  student: { ...ref('Student'), required: true },
  route: { ...ref('TransportRoute'), required: true },
  stop: { type: Schema.Types.ObjectId, required: true }, // id of a stop in route.stops
  stopName: String, // denormalised, so a renamed stop keeps history clear
  pickup: { type: Boolean, default: true },
  drop: { type: Boolean, default: true },
  monthlyFee: { type: Number, default: 0 }, // locked at assignment time
  startDate: { type: String, required: true },
  endDate: String,
  status: { type: String, enum: ['active', 'paused', 'cancelled'], default: 'active' },
  notes: String,
}, opts).index({ student: 1, status: 1 }).index({ route: 1, status: 1 }))

export const TransportAttendance = model('TransportAttendance', new Schema({
  student: { ...ref('Student'), required: true },
  route: { ...ref('TransportRoute'), required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  direction: { type: String, enum: ['pickup', 'drop'], required: true },
  status: { type: String, enum: ['boarded', 'absent', 'skipped'], required: true },
  stopName: String,
  markedBy: ref('User'),
  at: Date,
}, opts).index({ student: 1, date: 1, direction: 1 }, { unique: true }).index({ route: 1, date: 1 }))

export const TransportInvoice = model('TransportInvoice', new Schema({
  student: { ...ref('Student'), required: true },
  route: ref('TransportRoute'),
  assignment: ref('TransportAssignment'),
  month: { type: String, required: true }, // "2026-10"
  amount: { type: Number, required: true },
  paid: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  dueDate: String,
  status: { type: String, enum: ['due', 'paid', 'overdue', 'waived'], default: 'due' },
  paidOn: String,
  mode: { type: String, enum: ['cash', 'upi', 'card', 'bank', 'cheque'] },
  receiptNo: String,
  collectedBy: ref('User'),
  note: String,
}, opts).index({ student: 1, month: 1 }, { unique: true }).index({ route: 1, month: 1 }))

// A student / parent asks for a seat on a route; staff approve it into an assignment.
export const TransportRequest = model('TransportRequest', new Schema({
  student: { ...ref('Student'), required: true },
  route: { ...ref('TransportRoute'), required: true },
  stop: { type: Schema.Types.ObjectId, required: true },
  stopName: String,
  pickup: { type: Boolean, default: true },
  drop: { type: Boolean, default: true },
  monthlyFee: Number, // the stop's fee when applied (shown to the parent)
  startDate: { type: String, required: true },
  note: String,
  requestedBy: ref('User'),
  requestedByName: String,
  requestedByRole: String,
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
  reviewedBy: String,
  reviewNote: String,
  reviewedAt: Date,
  assignment: ref('TransportAssignment'),
}, opts).index({ student: 1, createdAt: -1 }).index({ status: 1 }))

/* ── Academic calendar & home-screen banners ── */

export const CALENDAR_TYPES = ['holiday', 'event', 'exam', 'ptm', 'activity', 'other']
export const CalendarEvent = model('CalendarEvent', new Schema({
  title: { type: String, required: true, trim: true },
  type: { type: String, enum: CALENDAR_TYPES, default: 'event' },
  start: { type: String, required: true }, // YYYY-MM-DD
  end: String, // last day (inclusive); empty = one day
  description: String,
  audience: { type: String, enum: ['all', 'students', 'parents', 'staff'], default: 'all' },
  wing: { type: String, enum: INSTITUTION_TYPES }, // empty (and no batch) = the whole institute
  batch: ref('Batch'), // one batch only
  createdBy: String,
}, opts).index({ start: 1 }))

export const Banner = model('Banner', new Schema({
  title: { type: String, required: true, trim: true },
  subtitle: String,
  image: { ...ref('StoredFile'), required: true },
  link: String, // a page of the portal (/my/fees) or a website
  audience: { type: String, enum: ['all', 'students', 'parents', 'staff'], default: 'all' },
  active: { type: Boolean, default: true },
  order: { type: Number, default: 0 },
  startDate: String,
  endDate: String,
  createdBy: String,
}, opts))

/* ── Seminars & live classes (online on Zoom / any link, or in a hall) ── */

export const Seminar = model('Seminar', new Schema({
  title: { type: String, required: true, trim: true },
  description: String,
  speaker: String, // name and designation of the guest / teacher
  date: { type: String, required: true }, // YYYY-MM-DD
  start: { type: String, required: true }, // HH:MM (institute time)
  durationMin: { type: Number, default: 60 },
  // Who it is for: everyone, students (and their parents), parents only or staff only;
  // narrowed to one wing or to some classes.
  audience: { type: String, enum: ['all', 'students', 'parents', 'staff'], default: 'students' },
  wing: { type: String, enum: INSTITUTION_TYPES },
  batches: [ref('Batch')],
  mode: { type: String, enum: ['zoom', 'link', 'offline'], default: 'zoom' },
  joinUrl: String, // Zoom join link, or any other meeting link
  startUrl: String, // Zoom host link (staff only)
  meetingId: String,
  passcode: String,
  venue: String, // offline: hall / room
  record: { type: Boolean, default: false }, // Zoom cloud recording (paid Zoom plans)
  recordingUrl: String, // shared after the seminar
  status: { type: String, enum: ['scheduled', 'cancelled'], default: 'scheduled' },
  registrations: [new Schema({ student: ref('Student'), name: String, at: { type: Date, default: Date.now } }, { _id: false })],
  createdBy: String,
}, opts).index({ date: 1 }))

/* ── Library (books, issue / return, fines) ── */

export const Book = model('Book', new Schema({
  title: { type: String, required: true, trim: true },
  author: { type: String, trim: true },
  isbn: { type: String, trim: true },
  accessionNo: { type: String, trim: true }, // library's own number
  publisher: String,
  category: String, // Fiction, Reference, Textbook…
  subject: String,
  language: String,
  edition: String,
  shelf: String, // rack / shelf location
  copies: { type: Number, default: 1, min: 0 },
  price: Number,
  notes: String,
}, opts).index({ title: 1 }))

export const BookIssue = model('BookIssue', new Schema({
  book: { ...ref('Book'), required: true },
  memberType: { type: String, enum: ['student', 'staff'], default: 'student' },
  student: ref('Student'),
  staff: ref('Staff'),
  issuedOn: { type: String, required: true },
  dueOn: { type: String, required: true },
  returnedOn: String,
  status: { type: String, enum: ['issued', 'returned', 'lost'], default: 'issued' },
  fine: { type: Number, default: 0 }, // fixed when the book is returned / marked lost
  finePaid: { type: Boolean, default: false },
  issuedBy: String,
  returnedTo: String,
  notes: String,
}, opts).index({ status: 1, dueOn: 1 }).index({ student: 1, createdAt: -1 }).index({ book: 1, status: 1 }))

/* ── Activity log (super admin monitoring) ── */

export const ActivityLog = model('ActivityLog', new Schema({
  user: ref('User'),
  userName: String,
  role: String,
  wings: [String], // the actor's wings at the time ([] = whole institute)
  action: { type: String, enum: ['create', 'update', 'delete', 'login', 'login_failed', 'logout', 'ai', 'other'], required: true },
  module: String,
  summary: String,
  method: String,
  path: String,
  target: String,
  status: Number,
  detail: Schema.Types.Mixed,
  ip: String,
}, { timestamps: { createdAt: true, updatedAt: false } }).index({ createdAt: -1 }).index({ user: 1, createdAt: -1 }).index({ module: 1, createdAt: -1 }))

/* ── Certificates ── */

// Template text uses {{placeholders}} (see CERT_FIELDS in routes/certificates.js);
// it is filled in and frozen on each certificate when issued.
export const CERT_KINDS = ['bonafide', 'character', 'transfer', 'merit', 'appreciation', 'participation', 'completion', 'custom']
export const CERT_STYLES = ['classic', 'royal', 'modern', 'elegant']

export const CertificateTemplate = model('CertificateTemplate', new Schema({
  name: { type: String, required: true, trim: true },
  kind: { type: String, enum: CERT_KINDS, default: 'custom' },
  code: { type: String, required: true, uppercase: true, trim: true }, // serial prefix, e.g. BON
  heading: { type: String, required: true, trim: true },
  body: { type: String, required: true },
  style: { type: String, enum: CERT_STYLES, default: 'classic' },
  orientation: { type: String, enum: ['portrait', 'landscape'], default: 'portrait' },
  signatories: { type: [String], default: ['Class Teacher', 'Principal'] },
  active: { type: Boolean, default: true },
}, opts))

export const Certificate = model('Certificate', new Schema({
  serialNo: { type: String, required: true, unique: true },
  template: ref('CertificateTemplate'),
  kind: { type: String, enum: CERT_KINDS, default: 'custom' },
  student: { ...ref('Student'), required: true },
  batch: ref('Batch'),
  heading: { type: String, required: true },
  body: { type: String, required: true },
  style: { type: String, enum: CERT_STYLES, default: 'classic' },
  orientation: { type: String, enum: ['portrait', 'landscape'], default: 'portrait' },
  signatories: [String],
  // Signatures and seal copied at issue time, so later changes do not alter old certificates.
  signs: [new Schema({ title: String, name: String, image: ref('StoredFile') }, { _id: false })],
  seal: ref('StoredFile'),
  // Ed25519 signature of the certificate content with the institute's key (routes/certificates.js).
  digitalSig: String,
  sigKey: String,
  signedAt: Date,
  extras: { type: Schema.Types.Mixed, default: {} },
  issuedOn: { type: String, required: true },
  issuedBy: ref('User'),
  issuedByName: String,
  shared: { type: Boolean, default: true }, // visible in the student / parent portal
  status: { type: String, enum: ['issued', 'revoked'], default: 'issued' },
  revokedReason: String,
  revokedAt: Date,
}, opts).index({ student: 1, createdAt: -1 }).index({ batch: 1, createdAt: -1 }))

// The institute's key for signing certificates. Never synced to desktop apps.
export const SigningKey = model('SigningKey', new Schema({
  kid: { type: String, required: true, unique: true },
  publicKey: { type: String, required: true },
  privateKey: { type: String, required: true },
}, opts))

/* ── Payroll (salary structures, monthly payslips, advances) ── */

// A component is either a fixed monthly amount or a percent of basic.
const payComponentSchema = new Schema({
  name: { type: String, required: true, trim: true },
  calc: { type: String, enum: ['fixed', 'percent'], default: 'fixed' },
  value: { type: Number, default: 0 },
}, { _id: false })

export const SalaryStructure = model('SalaryStructure', new Schema({
  staff: { ...ref('Staff'), required: true, unique: true },
  basic: { type: Number, default: 0 },
  earnings: [payComponentSchema], // HRA, DA, conveyance, special allowance…
  deductions: [payComponentSchema], // fixed deductions not prorated by paid days
  pf: { type: Boolean, default: false }, // employee PF 12% of basic (basic capped at pfCap)
  pfCap: { type: Number, default: 15000 },
  esi: { type: Boolean, default: false }, // 0.75% of gross while gross ≤ 21,000
  professionalTax: { type: Number, default: 0 },
  tds: { type: Number, default: 0 }, // monthly income-tax deduction
  paymentMode: { type: String, enum: ['bank', 'cash', 'cheque', 'upi'], default: 'bank' },
  bankName: String,
  accountNo: String,
  ifsc: { type: String, uppercase: true, trim: true },
  pan: { type: String, uppercase: true, trim: true },
  uan: String,
  notes: String,
}, opts))

const lineSchema = new Schema({ name: String, amount: Number }, { _id: false })

export const Payslip = model('Payslip', new Schema({
  staff: { ...ref('Staff'), required: true },
  month: { type: String, required: true }, // "2026-10"
  slipNo: { type: String, unique: true, sparse: true },
  wings: [String], // staff wings when generated, for wing scoping
  // Frozen copy of the staff details and structure used, so later edits don't change old slips.
  staffName: String,
  designation: String,
  department: String,
  structure: Schema.Types.Mixed,
  workingDays: { type: Number, required: true },
  paidDays: { type: Number, required: true },
  earnings: [lineSchema],
  deductions: [lineSchema],
  additions: [lineSchema], // one-off bonus / arrears / overtime for this month
  extraDeductions: [lineSchema], // one-off fines / recoveries for this month
  advanceRecovery: [{ advance: ref('SalaryAdvance'), amount: Number, _id: false }],
  gross: { type: Number, default: 0 },
  totalDeductions: { type: Number, default: 0 },
  net: { type: Number, default: 0 },
  status: { type: String, enum: ['draft', 'approved', 'paid'], default: 'draft' },
  approvedBy: String,
  approvedAt: Date,
  paidOn: String,
  mode: { type: String, enum: ['bank', 'cash', 'cheque', 'upi'] },
  reference: String,
  paidBy: ref('User'),
  note: String,
}, opts).index({ staff: 1, month: 1 }, { unique: true }).index({ month: 1, status: 1 }))

export const SalaryAdvance = model('SalaryAdvance', new Schema({
  staff: { ...ref('Staff'), required: true },
  kind: { type: String, enum: ['advance', 'loan'], default: 'advance' },
  amount: { type: Number, required: true },
  givenOn: { type: String, required: true },
  monthlyDeduction: { type: Number, required: true },
  recovered: { type: Number, default: 0 },
  mode: { type: String, enum: ['bank', 'cash', 'cheque', 'upi'], default: 'cash' },
  status: { type: String, enum: ['open', 'closed'], default: 'open' },
  wings: [String],
  note: String,
  createdBy: ref('User'),
}, opts).index({ staff: 1, status: 1 }))

/* ── Finance ledger: income and expenses other than fees and salaries ── */

export const FinanceEntry = model('FinanceEntry', new Schema({
  type: { type: String, enum: ['income', 'expense'], required: true },
  category: { type: String, required: true, trim: true },
  amount: { type: Number, required: true, min: 0 },
  date: { type: String, required: true },
  mode: { type: String, enum: ['cash', 'upi', 'card', 'bank', 'cheque'], default: 'cash' },
  party: String, // paid to / received from
  reference: String, // bill / voucher / cheque number
  voucherNo: { type: String, unique: true, sparse: true },
  wing: { type: String, enum: INSTITUTION_TYPES }, // empty = whole institute
  note: String,
  createdBy: ref('User'),
  createdByName: String,
}, opts).index({ date: -1 }).index({ type: 1, category: 1 }))

/* ── Biometric attendance (staff + students) ── */

// A fingerprint / face machine (eSSL, ZKTeco… pushing over ADMS) or a face-recognition
// kiosk (a tablet / PC browser opening /kiosk/<token>). Central server only.
export const BiometricDevice = model('BiometricDevice', new Schema({
  name: { type: String, required: true, trim: true },
  kind: { type: String, enum: ['essl', 'kiosk'], required: true },
  serialNo: { type: String, trim: true, uppercase: true }, // machine SN (essl)
  token: String, // kiosk link
  location: String,
  wings: wingsField,
  status: { type: String, enum: ['active', 'pending', 'disabled'], default: 'active' }, // pending = unknown machine knocking
  acceptFrom: String, // YYYY-MM-DD: older punches in the machine's memory are ignored
  lastSeenAt: Date,
  lastIp: String,
  info: Schema.Types.Mixed, // firmware, user / fingerprint / log counts reported by the machine
  // ADMS bookkeeping: upload stamps, server → machine commands, user names typed on the machine.
  attStamp: String,
  opStamp: String,
  legacy: { type: Boolean, default: false }, // older firmware: DATA USER instead of DATA UPDATE USERINFO
  cmdSeq: { type: Number, default: 0 },
  commands: [new Schema({
    id: Number,
    cmd: String,
    label: String,
    status: { type: String, enum: ['queued', 'sent', 'done', 'failed'], default: 'queued' },
    tries: { type: Number, default: 0 },
    sentAt: Date,
    doneAt: Date,
    result: String,
  }, { _id: false })],
  deviceUsers: Schema.Types.Mixed, // { PIN: name } as typed on the machine
  createdBy: String,
}, opts)
  .index({ serialNo: 1 }, { unique: true, partialFilterExpression: { serialNo: { $type: 'string' } } })
  .index({ token: 1 }, { unique: true, partialFilterExpression: { token: { $type: 'string' } } }))

// Every punch from any source. A staff member's day is computed from these; a student's
// first punch of the day marks them present.
export const Punch = model('Punch', new Schema({
  staff: ref('Staff'),
  student: ref('Student'),
  bioId: String, // machine user ID (kept for punches of IDs not yet linked to anyone)
  at: { type: Date, required: true },
  date: { type: String, required: true }, // institute-local YYYY-MM-DD
  time: { type: String, required: true }, // HH:MM:SS
  source: { type: String, enum: ['device', 'face', 'phone', 'manual'], required: true },
  device: ref('BiometricDevice'),
  verify: String, // fingerprint / face / card / password / passkey…
  lat: Number,
  lng: Number,
  accuracy: Number,
  distance: Number, // metres from the nearest campus location (phone)
  score: Number, // face match distance (lower = closer)
  note: String,
  by: String, // who entered a manual punch
}, opts)
  .index({ date: 1, at: -1 })
  .index({ staff: 1, date: 1 })
  .index({ student: 1, date: 1 })
  .index({ device: 1, bioId: 1, at: 1 }, { unique: true, partialFilterExpression: { source: 'device' } }))

// One row per staff member per day. The status comes from the punches (P / HD) unless it
// was set by hand (manual), e.g. leave or a correction.
export const StaffAttendance = model('StaffAttendance', new Schema({
  staff: { ...ref('Staff'), required: true },
  date: { type: String, required: true },
  status: { type: String, enum: ['P', 'HD', 'A', 'L'], required: true }, // present, half day, absent, leave
  in: String, // HH:MM
  out: String,
  workedMinutes: Number,
  lateMinutes: { type: Number, default: 0 },
  earlyMinutes: { type: Number, default: 0 },
  punches: { type: Number, default: 0 },
  manual: { type: Boolean, default: false },
  note: String,
  by: String,
}, opts).index({ staff: 1, date: 1 }, { unique: true }).index({ date: 1 }))

// Face templates: 128-number descriptors computed in the browser (face-api), never photos.
export const FaceProfile = model('FaceProfile', new Schema({
  staff: ref('Staff'),
  student: ref('Student'),
  descriptors: { type: [[Number]], required: true },
  by: String,
}, opts)
  .index({ staff: 1 }, { unique: true, partialFilterExpression: { staff: { $type: 'objectId' } } })
  .index({ student: 1 }, { unique: true, partialFilterExpression: { student: { $type: 'objectId' } } }))

// A staff member's phone registered for fingerprint punches (WebAuthn credential).
export const PhoneCredential = model('PhoneCredential', new Schema({
  user: { ...ref('User'), required: true },
  staff: { ...ref('Staff'), required: true },
  credId: { type: String, required: true, unique: true }, // base64url
  publicKey: { type: Buffer, required: true },
  counter: { type: Number, default: 0 },
  transports: [String],
  name: String,
  lastUsedAt: Date,
}, opts).index({ staff: 1 }))

/* ── Live bus tracking (central server only, never synced to desktops) ── */

// Latest position of each vehicle, from the driver's phone or a GPS tracker.
export const VehicleLocation = model('VehicleLocation', new Schema({
  vehicle: { ...ref('Vehicle'), required: true, unique: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  speed: Number, // km/h
  heading: Number, // degrees, 0 = north
  accuracy: Number, // metres
  at: { type: Date, required: true }, // when the device took the fix
  source: { type: String, enum: ['phone', 'device'] },
}))

// The path driven, for the map. Removed automatically after 3 days.
export const VehiclePing = model('VehiclePing', new Schema({
  vehicle: { ...ref('Vehicle'), required: true },
  lat: Number,
  lng: Number,
  speed: Number,
  at: { type: Date, required: true },
}).index({ vehicle: 1, at: 1 }).index({ at: 1 }, { expireAfterSeconds: 3 * 86_400 }))

/* ── Desktop sync ── */

export const SyncTombstone = model('SyncTombstone', new Schema({
  model: { type: String, required: true },
  docId: { type: Schema.Types.ObjectId, required: true },
  deletedAt: { type: Date, required: true },
}).index({ model: 1, docId: 1 }, { unique: true }).index({ deletedAt: 1, _id: 1 }))

// Desktop app only: one document holding the sync cursors and status.
export const SyncState = model('SyncState', new Schema({
  key: { type: String, default: 'state', unique: true },
  cursors: { type: Schema.Types.Mixed, default: {} }, // per collection: { t, id } of the last pulled change
  pushedAt: Date, // local changes after this are sent on the next push
  initialized: { type: Boolean, default: false }, // first full download finished
  lastSyncAt: Date,
  conflicts: { type: [Schema.Types.Mixed], default: [] },
}, { minimize: false }))
