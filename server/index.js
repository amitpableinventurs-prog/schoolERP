import path from 'node:path'
import { createRequire } from 'node:module'
import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import compression from 'compression'
import { config } from './config.js'
import { connectDatabase, initTenant } from './db.js'
import { moduleGate, requireAuth } from './auth.js'
import { startScheduler } from './automation.js'
import { aiEnabled } from './ai.js'
import { setAgentApp } from './api-agent.js'
import coreRoutes from './routes/core.js'
import academicRoutes from './routes/academics.js'
import examRoutes from './routes/exams.js'
import officeRoutes from './routes/office.js'
import portalRoutes from './routes/portal.js'
import parentRoutes from './routes/parent.js'
import lmsRoutes from './routes/lms.js'
import superadminRoutes from './routes/superadmin.js'
import transportRoutes from './routes/transport.js'
import payrollRoutes from './routes/payroll.js'
import financeRoutes from './routes/finance.js'
import certificateRoutes, { verifyCertificate } from './routes/certificates.js'
import fileRoutes from './routes/files.js'
import campusRoutes from './routes/campus.js'
import libraryRoutes from './routes/library.js'
import seminarRoutes from './routes/seminars.js'
import whatsappRoutes, { whatsappWebhook } from './routes/whatsapp.js'
import { gpsPublic, gpsStaff } from './routes/gps.js'
import biometricRoutes from './routes/biometric.js'
import { admsRoutes, kioskRoutes } from './routes/biometric-public.js'
import { Setting } from './models.js'
import { activityLogger } from './activity.js'
import { ensureIndexes, runWithTenant } from './tenancy.js'
import { loadSigningKeys } from './license.js'
import platformRoutes from './platform/routes.js'
import { resolveTenant } from './platform/resolve.js'
import { ensureMainTenant, Tenant, tenantBlock, tenantCtx } from './platform/store.js'
import syncRoutes from './sync/central.js'
import { desktopGuard, desktopRoutes, loadLicense } from './desktop.js'
import { startSyncClient } from './sync/client.js'
import { hasModule } from '../shared/modules.js'

const desktop = config.mode === 'desktop'
const app = express()
// The AI assistant reads through this same app, as the logged-in user.
setAgentApp(app)

// Only trust X-Forwarded-For from a proxy on this machine (Vite in dev, nginx/Apache in production).
app.set('trust proxy', 'loopback')
app.disable('x-powered-by')
// Old / beta addresses forward to the live site, so links in old emails and
// bookmarks never open an outdated copy (REDIRECT_HOSTS + APP_URL in .env).
if (config.redirectHosts.length && config.appUrl) {
  app.use((req, res, next) => {
    if (!config.redirectHosts.includes(req.hostname.toLowerCase())) return next()
    res.redirect(req.method === 'GET' || req.method === 'HEAD' ? 301 : 308, `${config.appUrl}${req.originalUrl}`)
  })
}
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }))
app.use(compression())
// Other web origins explicitly allowed to use the API with the login cookie (CORS_ORIGINS).
if (config.corsOrigins.length) {
  const allowed = new Set(config.corsOrigins)
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin')
    if (origin && allowed.has(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' })
      if (req.method === 'OPTIONS') {
        res.set({ 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' })
        return res.sendStatus(204)
      }
    }
    next()
  })
}
// API answers are live data: never let a browser, app WebView or the hosting's
// cache (LiteSpeed) serve an old copy (notices / calendar "not updating").
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
// Desktop apps sync through here (own body parser; the licence picks the institute).
if (!desktop) app.use('/api/sync', syncRoutes)
// eSSL / ZKTeco attendance machines push punches here (ADMS; fixed /iclock paths, plain text).
if (!desktop) app.use('/iclock', admsRoutes)
// Face-recognition model files for the face kiosk and face enrolment (from the npm package).
try {
  const modelDir = path.join(path.dirname(createRequire(import.meta.url).resolve('@vladmandic/face-api/package.json')), 'model')
  app.use('/face-models', express.static(modelDir, { maxAge: '7d', fallthrough: false }))
} catch {
  console.warn('[biometric] @vladmandic/face-api is not installed - the face kiosk will not work.')
}
// File uploads have their own, larger body limit (see routes/files.js).
// The WhatsApp webhook keeps the raw body: Meta's signature is computed over it.
const smallJson = express.json({ limit: '2mb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/whatsapp/webhook')) req.rawBody = buf } })
app.use((req, res, next) => (req.path.startsWith('/api/files') ? next() : smallJson(req, res, next)))
app.use(cookieParser())
if (desktop) {
  app.use('/api/desktop', desktopRoutes)
  app.use('/api', desktopGuard)
} else {
  app.use('/api/platform', platformRoutes)
  app.use('/api', resolveTenant)
}
app.use('/api', moduleGate)
app.use('/api', activityLogger)

// Public certificate check (no login), lightly rate-limited against serial guessing.
const verifyHits = new Map()
app.get('/api/verify/:serial', (req, res, next) => {
  const now = Date.now()
  const hit = verifyHits.get(req.ip)
  const entry = hit && hit.until > now ? hit : { count: 0, until: now + 10 * 60_000 }
  entry.count++
  verifyHits.set(req.ip, entry)
  if (verifyHits.size > 5000) verifyHits.clear()
  if (entry.count > 30) return res.status(429).json({ error: 'Too many checks. Please try again in a few minutes.' })
  next()
}, verifyCertificate)

// Bus positions from drivers' phones and GPS trackers (no login; the tracking token identifies the bus).
if (!desktop) app.use('/api/gps', gpsPublic)
// The face kiosk at the gate (no login; the token in its link identifies the kiosk).
if (!desktop) app.use('/api/kiosk', kioskRoutes)
// WhatsApp delivery receipts from Meta (no login; signed with the app secret when one is saved).
if (!desktop) app.use('/api/whatsapp/webhook', whatsappWebhook)

// Uploaded files: public ones (logo, banners) without login, the rest checked per file.
app.use('/api/files', fileRoutes)
app.use('/api', coreRoutes)
app.use('/api/portal', requireAuth, portalRoutes)
app.use('/api/parent', requireAuth, parentRoutes)
// Examination before academics: its fixed paths (/exams/schedule…) must win over /exams/:id.
app.use('/api', requireAuth, examRoutes)
app.use('/api', requireAuth, academicRoutes)
app.use('/api', requireAuth, officeRoutes)
app.use('/api', requireAuth, lmsRoutes)
app.use('/api', requireAuth, superadminRoutes)
app.use('/api', requireAuth, transportRoutes)
// Live tracking needs the internet, so the desktop app does not have it.
if (!desktop) app.use('/api', requireAuth, gpsStaff)
app.use('/api', requireAuth, payrollRoutes)
app.use('/api', requireAuth, financeRoutes)
app.use('/api', requireAuth, certificateRoutes)
app.use('/api', requireAuth, campusRoutes)
app.use('/api', requireAuth, libraryRoutes)
app.use('/api', requireAuth, seminarRoutes)
app.use('/api', requireAuth, whatsappRoutes)
app.use('/api', requireAuth, biometricRoutes)
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }))

// In production this server also serves the built React app.
if (config.isProduction) {
  app.use('/assets', express.static(path.join(config.paths.dist, 'assets'), { maxAge: '1y', immutable: true }))
  app.use(express.static(config.paths.dist, { index: false, maxAge: '1h' }))
  // `root` keeps the dot-folder check to the file name: an absolute path through a folder
  // like desktop/.stage would otherwise be refused as a dotfile (404 "Not Found").
  app.get(/.*/, (req, res) => res.sendFile('index.html', { root: config.paths.dist }))
}

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'The file or form is too big to upload.' })
  if (error.name === 'ValidationError') {
    return res.status(422).json({ error: Object.values(error.errors).map((e) => e.message).join(' ') })
  }
  if (error.name === 'CastError') return res.status(400).json({ error: `Invalid value for ${error.path}.` })
  if (error.code === 11000) {
    const field = Object.keys(error.keyPattern || {})[0] || 'value'
    return res.status(409).json({ error: `That ${field} is already in use.` })
  }
  if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message })
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' })
  if (error.status) return res.status(error.status).json({ error: error.message })
  console.error(error)
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' })
})

// Modules released after the main institute was set up are switched on for it once;
// after that the owner console decides (switching one off again sticks).
const NEW_MODULES = ['biometric']
async function offerNewModules(main) {
  const missing = NEW_MODULES.filter((m) => main.modules && !main.modules.includes(m))
  if (!missing.length) return
  await runWithTenant(tenantCtx(main), async () => {
    const done = (await Setting.findOne({}, 'migrations').lean())?.migrations || []
    const todo = missing.filter((m) => !done.includes(`module-${m}`))
    if (!todo.length) return
    await Tenant.updateOne({ _id: main._id }, { $addToSet: { modules: { $each: todo } } })
    await Setting.updateOne({}, { $addToSet: { migrations: { $each: todo.map((m) => `module-${m}`) } } })
    console.log(`[platform] Switched on new module(s) for the main institute: ${todo.join(', ')}`)
  })
}

// Runs fn once per active institute (central server).
async function eachTenant(fn, module) {
  for (const tenant of await Tenant.find({ status: 'active' }).lean()) {
    if (tenantBlock(tenant) || !hasModule(tenant.modules, module)) continue
    await runWithTenant(tenantCtx(tenant), fn).catch((error) => console.error(`[${tenant.code}]`, error.message))
  }
}

try {
  await connectDatabase()
  if (desktop) {
    loadLicense()
    await ensureIndexes()
  } else {
    loadSigningKeys()
    // The database in MONGODB_URI is the "main" institute; the others come from the owner console.
    const main = await ensureMainTenant()
    await initTenant(main, { admin: config.auth.initialAdmin, demo: process.env.SEED_DEMO !== 'false' })
    await offerNewModules(main)
    for (const tenant of await Tenant.find({ isMain: { $ne: true }, status: 'active' }).lean()) await initTenant(tenant)
  }
} catch (error) {
  console.error(`[db] Could not start with MongoDB at ${config.mongoUri} - is MongoDB running?`)
  console.error(`     ${error.message}`)
  process.exit(1)
}

// Automation runs on the central server only, so messages are never queued twice.
if (desktop) startSyncClient()
else startScheduler((fn) => eachTenant(fn, 'automation'))

app.listen(config.port, config.host, () => {
  console.log(`[server] ${desktop ? 'Desktop' : 'Central'} API ready on http://${config.host || 'localhost'}:${config.port} (${config.isProduction ? 'production' : 'development'})`)
  if (desktop) console.log(`[sync] Central server: ${config.desktop.centralUrl}`)
  else console.log(config.platform.owner.email ? `[platform] Owner console: /owner (${config.platform.owner.email})` : '[platform] Set OWNER_EMAIL and OWNER_PASSWORD in .env to open the owner console at /owner')
  console.log(aiEnabled ? `[ai] AI enabled: ${config.ai.provider} (${config.ai.model}${config.ai.fallbackModel ? `, fallback ${config.ai.fallbackModel}` : ''})` : `[ai] ${config.ai.keyVar} not set - AI features are disabled, everything else works.`)
})
