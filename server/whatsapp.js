// WhatsApp Business (Meta Cloud API) sending for the automation Outbox.
//
// Credentials: the institute's own (saved under Automation → WhatsApp API), else
// WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_WABA_ID / WHATSAPP_ACCESS_TOKEN in .env.
//
// Meta only delivers free text to people who messaged the number in the last 24
// hours. Reminders to parents therefore go out as an approved *template*: the ERP
// message is put into the template's body variable. A template with one body
// variable gets the message; with two it gets the institute name and the message;
// with none (e.g. hello_world) it is sent as is, which is only useful for testing.
import crypto from 'node:crypto'
import { Outbox, Setting } from './models.js'
import { getSettings } from './insights.js'
import { httpError } from './util.js'

const env = (key) => process.env[key] || ''
const API_VERSION = env('WHATSAPP_API_VERSION') || 'v22.0'
const GRAPH = `https://graph.facebook.com/${API_VERSION}`
export const ERP_TEMPLATE = 'erp_update'

const savedConfig = async () => (await Setting.findOne({}, 'whatsapp').lean())?.whatsapp || {}

// Credentials plus the institute's sending choices (template, automatic sending).
export async function whatsappConfig() {
  const saved = await savedConfig()
  const own = saved.phoneNumberId && saved.accessToken
  const creds = own
    ? { phoneNumberId: saved.phoneNumberId, wabaId: saved.wabaId || '', accessToken: saved.accessToken, source: 'institute' }
    : env('WHATSAPP_PHONE_NUMBER_ID') && env('WHATSAPP_ACCESS_TOKEN')
      ? { phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'), wabaId: env('WHATSAPP_WABA_ID'), accessToken: env('WHATSAPP_ACCESS_TOKEN'), source: 'server' }
      : null
  return {
    creds,
    template: saved.template ?? env('WHATSAPP_TEMPLATE'),
    templateLang: saved.templateLang || env('WHATSAPP_TEMPLATE_LANG') || 'en',
    templateVars: saved.templateVars ?? 1,
    autoSend: Boolean(saved.autoSend),
    verifyToken: saved.verifyToken || env('WHATSAPP_VERIFY_TOKEN'),
    appSecret: saved.appSecret || env('WHATSAPP_APP_SECRET'),
  }
}

// What to do about Meta's most common refusals.
const HINTS = {
  133010: 'The number is not registered for the Cloud API yet: press “Register number” under Automation → WhatsApp API.',
  131030: 'With Meta’s test number, only the numbers added under “To” in WhatsApp → API Setup can receive messages.',
  131047: 'More than 24 hours since this person messaged you: choose an approved template under Automation → WhatsApp API.',
  132001: 'The chosen template does not exist in that language, or is not approved yet.',
  132000: 'The template’s number of variables does not match the “Variables” setting.',
  131026: 'This number is not on WhatsApp.',
  190: 'The access token has expired: generate a permanent System User token.',
}
// Errors about the account or template, not the recipient: every other message would fail too.
const ACCOUNT_LEVEL = new Set([190, 133010, 131031, 132000, 132001, 131042, 368, 10, 200])

async function graph(creds, method, path, body) {
  let res
  try {
    res = await fetch(`${GRAPH}/${path}`, {
      method,
      headers: { authorization: `Bearer ${creds.accessToken}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
  } catch (error) {
    throw httpError(502, `Could not reach WhatsApp (${error.name === 'TimeoutError' ? 'timed out' : error.message}).`)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = data.error || {}
    const detail = e.error_data?.details || e.error_user_msg || e.message || `request failed (${res.status})`
    const hint = HINTS[e.code] ? ` ${HINTS[e.code]}` : ''
    const error = httpError(res.status === 401 || e.code === 190 ? 401 : 502, `WhatsApp: ${detail}${e.code ? ` (code ${e.code})` : ''}.${hint}`)
    error.waCode = e.code
    throw error
  }
  return data
}

const need = (creds) => {
  if (!creds) throw httpError(422, 'WhatsApp API is not connected yet. Add it under Automation → WhatsApp API.')
  return creds
}

// Indian 10-digit numbers get the 91 country code; a leading 0 trunk prefix is dropped.
export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) d = `91${d}`
  return d.length >= 11 && d.length <= 15 ? d : null
}

// Template variables may not contain new lines, tabs or more than 4 spaces in a row.
const asParam = (text) => String(text).replace(/\s*[\r\n\t]+\s*/g, ' · ').replace(/ {4,}/g, '   ').trim().slice(0, 1000)

// Sends one message; returns Meta's message id.
export async function sendWhatsApp(phone, text, config) {
  const cfg = config || await whatsappConfig()
  const creds = need(cfg.creds)
  const to = waNumber(phone)
  if (!to) throw httpError(422, `"${phone || 'empty'}" is not a valid mobile number.`)
  let message
  if (cfg.template) {
    const values = cfg.templateVars >= 2 ? [cfg.institute || (await getSettings()).instituteName, text] : cfg.templateVars === 1 ? [text] : []
    message = {
      type: 'template',
      template: {
        name: cfg.template,
        language: { code: cfg.templateLang },
        ...(values.length && { components: [{ type: 'body', parameters: values.map((v) => ({ type: 'text', text: asParam(v) })) }] }),
      },
    }
  } else {
    message = { type: 'text', text: { body: String(text).slice(0, 4096), preview_url: true } }
  }
  const data = await graph(creds, 'POST', `${creds.phoneNumberId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...message })
  return data.messages?.[0]?.id || ''
}

// Sends Outbox messages (pending or failed). Each message is claimed first, so two
// sends running at once never message anyone twice.
export async function sendOutbox(filter, { limit = 300 } = {}) {
  const cfg = await whatsappConfig()
  need(cfg.creds)
  if (cfg.templateVars >= 2) cfg.institute = (await getSettings()).instituteName
  const ids = (await Outbox.find({ channel: 'whatsapp', status: { $in: ['pending', 'failed'] }, ...filter }, '_id').sort({ createdAt: 1 }).limit(limit).lean()).map((m) => m._id)
  const result = { sent: 0, failed: 0, errors: [] }
  for (const id of ids) {
    const stale = new Date(Date.now() - 5 * 60_000)
    const m = await Outbox.findOneAndUpdate(
      { _id: id, status: { $in: ['pending', 'failed'] }, $or: [{ sendingAt: null }, { sendingAt: { $lt: stale } }] },
      { sendingAt: new Date() },
      { returnDocument: 'after' },
    ).lean()
    if (!m) continue
    try {
      const waId = await sendWhatsApp(m.phone, m.message, cfg)
      await Outbox.updateOne({ _id: id }, { status: 'sent', sentAt: new Date(), via: 'api', waId, delivery: 'accepted', error: '', sendingAt: null })
      result.sent++
    } catch (error) {
      await Outbox.updateOne({ _id: id }, { status: 'failed', delivery: 'failed', error: error.message, sendingAt: null })
      result.failed++
      if (result.errors.length < 3 && !result.errors.includes(error.message)) result.errors.push(error.message)
      // A bad token or template fails every message the same way: stop instead of trying the rest.
      if (error.status === 401 || ACCOUNT_LEVEL.has(error.waCode)) break
    }
  }
  return result
}

// Automatic sending after a rule queues messages, when the institute turned it on.
export async function autoSendQueued(filter) {
  const cfg = await whatsappConfig()
  if (!cfg.autoSend || !cfg.creds) return null
  return sendOutbox(filter)
}

/* ── Setup helpers ── */

export async function testWhatsApp() {
  const { creds } = await whatsappConfig()
  need(creds)
  const n = await graph(creds, 'GET', `${creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status,name_status,messaging_limit_tier`)
  const test = /^\+?1 ?555/.test(n.display_phone_number || '')
  return {
    ok: true,
    source: creds.source,
    number: n.display_phone_number,
    name: n.verified_name,
    quality: n.quality_rating,
    tier: n.messaging_limit_tier || null,
    test,
    note: test ? 'This is Meta’s free test number: it can only message the (up to 5) numbers added under “To” in the Meta app’s WhatsApp → API Setup. Add a real business number there to message all parents.' : null,
  }
}

// Registers the number for the Cloud API (needed once; error 133010 until then). The
// 6-digit PIN becomes the number's two-step verification PIN: keep it safe.
export async function registerNumber(pin) {
  const { creds } = await whatsappConfig()
  need(creds)
  if (!/^\d{6}$/.test(String(pin || ''))) throw httpError(422, 'Enter a 6-digit PIN.')
  await graph(creds, 'POST', `${creds.phoneNumberId}/register`, { messaging_product: 'whatsapp', pin: String(pin) })
  return { ok: true }
}

// Approved templates the ERP can use, with how many body variables each has.
export async function listTemplates() {
  const { creds } = await whatsappConfig()
  need(creds)
  if (!creds.wabaId) throw httpError(422, 'Add the WhatsApp Business Account ID to list templates.')
  const data = await graph(creds, 'GET', `${creds.wabaId}/message_templates?fields=name,status,language,category,components&limit=200`)
  return (data.data || []).map((t) => {
    const body = (t.components || []).find((c) => c.type === 'BODY')
    const others = (t.components || []).filter((c) => c.type !== 'BODY' && c.type !== 'FOOTER' && !(c.type === 'HEADER' && c.format === 'TEXT' && !/\{\{/.test(c.text || '')) && c.type !== 'BUTTONS')
    const vars = new Set((body?.text || '').match(/\{\{\s*\w+\s*\}\}/g) || []).size
    return {
      name: t.name, language: t.language, status: t.status, category: t.category, body: body?.text || '', vars,
      // Media headers, carousels or header variables need extra data the ERP does not send.
      usable: t.status === 'APPROVED' && vars <= 2 && !others.length,
    }
  })
}

// Submits the ERP's own template (one variable for the whole message) for Meta's review.
export async function createErpTemplate() {
  const { creds } = await whatsappConfig()
  need(creds)
  if (!creds.wabaId) throw httpError(422, 'Add the WhatsApp Business Account ID first.')
  const data = await graph(creds, 'POST', `${creds.wabaId}/message_templates`, {
    name: ERP_TEMPLATE,
    language: 'en',
    category: 'UTILITY',
    components: [{
      type: 'BODY',
      text: 'Hello, here is an update from the institute office:\n\n{{1}}\n\nPlease contact the office if you have any questions.',
      example: { body_text: [['Dear Mr. Sharma, Aarav was absent today (5 Dec) from Class 10-A. Please inform us of the reason. - Sunrise Public School']] },
    }],
  })
  return { id: data.id, status: data.status, category: data.category }
}

/* ── Webhook (delivery receipts) ── */

export const newVerifyToken = () => crypto.randomBytes(18).toString('base64url')

// Meta signs each webhook with the app secret; checked when one is saved.
export function signatureOk(rawBody, header, appSecret) {
  if (!appSecret) return true
  if (!rawBody || !header?.startsWith('sha256=')) return false
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
  return expected.length === header.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header))
}

const DELIVERY_RANK = { accepted: 0, sent: 1, delivered: 2, read: 3 }

// Applies "sent / delivered / read / failed" receipts to Outbox messages.
export async function applyStatuses(body) {
  let updated = 0
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      for (const s of change.value?.statuses || []) {
        if (!s.id || !s.status) continue
        const m = await Outbox.findOne({ waId: s.id }, 'delivery').lean()
        if (!m) continue
        if (s.status === 'failed') {
          const e = s.errors?.[0] || {}
          await Outbox.updateOne({ _id: m._id }, { status: 'failed', delivery: 'failed', error: `WhatsApp: ${e.error_data?.details || e.message || e.title || 'not delivered'}${e.code ? ` (code ${e.code})` : ''}` })
          updated++
        } else if ((DELIVERY_RANK[s.status] ?? -1) > (DELIVERY_RANK[m.delivery] ?? -1)) {
          // Receipts can arrive out of order: never step back from "read" to "delivered".
          await Outbox.updateOne({ _id: m._id }, { delivery: s.status })
          updated++
        }
      }
    }
  }
  return updated
}
