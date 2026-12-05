// WhatsApp Business API connection (Automation → WhatsApp API) and sending Outbox
// messages through it. The webhook (delivery receipts from Meta) is public; it is
// mounted before the login check in index.js.
import { Router } from 'express'
import { staffOnly, superOnly } from '../auth.js'
import { Setting } from '../models.js'
import { wingFilter } from '../scope.js'
import { asyncHandler, httpError } from '../util.js'
import { applyStatuses, createErpTemplate, ERP_TEMPLATE, listTemplates, newVerifyToken, registerNumber, sendOutbox, sendWhatsApp, signatureOk, testWhatsApp, whatsappConfig } from '../whatsapp.js'
import { config } from '../config.js'

const router = Router()
const saved = async () => (await Setting.findOne({}, 'whatsapp').lean())?.whatsapp || {}

router.get('/whatsapp', staffOnly, asyncHandler(async (req, res) => {
  const s = await saved()
  const cfg = await whatsappConfig()
  res.json({
    connected: Boolean(cfg.creds),
    source: cfg.creds?.source || null,
    phoneNumberId: s.phoneNumberId || '',
    wabaId: s.wabaId || cfg.creds?.wabaId || '',
    hasToken: Boolean(s.accessToken),
    template: cfg.template || '',
    templateLang: cfg.templateLang,
    templateVars: cfg.templateVars,
    autoSend: cfg.autoSend,
    erpTemplate: ERP_TEMPLATE,
    // Meta → WhatsApp → Configuration → Webhook: this address and verify token.
    webhookUrl: `${config.appUrl || `${req.protocol}://${req.get('host')}`}/api/whatsapp/webhook`,
    verifyToken: req.user.role === 'superadmin' ? cfg.verifyToken || '' : '',
    hasAppSecret: Boolean(s.appSecret),
  })
}))

router.put('/whatsapp', superOnly, asyncHandler(async (req, res) => {
  const b = req.body || {}
  const cur = await saved()
  const str = (v, fallback) => String(v ?? fallback ?? '').trim()
  const next = {
    phoneNumberId: str(b.phoneNumberId, cur.phoneNumberId).replace(/\D/g, ''),
    wabaId: str(b.wabaId, cur.wabaId).replace(/\D/g, ''),
    // Empty secret fields keep the saved ones.
    accessToken: str(b.accessToken).replace(/^"|"$/g, '') || cur.accessToken || '',
    appSecret: str(b.appSecret) || cur.appSecret || '',
    template: str(b.template, cur.template),
    templateLang: str(b.templateLang, cur.templateLang) || 'en',
    templateVars: Math.min(2, Math.max(0, Number(b.templateVars ?? cur.templateVars ?? 1) || 0)),
    autoSend: b.autoSend == null ? Boolean(cur.autoSend) : Boolean(b.autoSend),
    verifyToken: cur.verifyToken || newVerifyToken(),
  }
  if (next.template && !/^[a-z0-9_]+$/.test(next.template)) throw httpError(422, 'Template names use lowercase letters, digits and _ only.')
  if (b.disconnect) Object.assign(next, { phoneNumberId: '', wabaId: '', accessToken: '', appSecret: '', autoSend: false })
  await Setting.updateOne({}, { $set: { whatsapp: next } }, { upsert: true })
  res.json({ ok: true })
}))

router.post('/whatsapp/test', superOnly, asyncHandler(async (req, res) => res.json(await testWhatsApp())))

router.post('/whatsapp/register', superOnly, asyncHandler(async (req, res) => res.json(await registerNumber(req.body.pin))))

router.get('/whatsapp/templates', superOnly, asyncHandler(async (req, res) => res.json(await listTemplates())))

router.post('/whatsapp/templates', superOnly, asyncHandler(async (req, res) => res.json(await createErpTemplate())))

// A test message to one number, in the chosen template.
router.post('/whatsapp/send-test', superOnly, asyncHandler(async (req, res) => {
  const text = String(req.body.message || 'Test message from the ERP. WhatsApp is connected.').slice(0, 1000)
  res.json({ ok: true, id: await sendWhatsApp(req.body.phone, text) })
}))

// Sends the chosen pending / failed WhatsApp messages from the Outbox.
router.post('/outbox/send-api', staffOnly, asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.slice(0, 500) : []
  if (!ids.length) throw httpError(422, 'Choose the messages to send.')
  res.json(await sendOutbox({ _id: { $in: ids }, ...(await wingFilter(req, 'wing')) }))
}))

export default router

/* ── Public webhook ── */

export const whatsappWebhook = Router()

// Meta checks the address once with the verify token shown in the ERP.
whatsappWebhook.get('/', asyncHandler(async (req, res) => {
  const { verifyToken } = await whatsappConfig()
  if (req.query['hub.mode'] === 'subscribe' && verifyToken && req.query['hub.verify_token'] === verifyToken) {
    return res.type('text/plain').send(String(req.query['hub.challenge'] || ''))
  }
  res.sendStatus(403)
}))

whatsappWebhook.post('/', asyncHandler(async (req, res) => {
  const { appSecret } = await whatsappConfig()
  if (!signatureOk(req.rawBody, req.get('x-hub-signature-256'), appSecret)) return res.sendStatus(401)
  await applyStatuses(req.body)
  res.sendStatus(200)
}))
