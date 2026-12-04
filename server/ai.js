import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat, betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import { config } from './config.js'
import { httpError, ymd } from './util.js'
import { createCompatClient } from './llm.js'
import { areaSummary, readMap } from './api-catalog.js'
import { apiRead, forwardHeaders, makeApiTools } from './api-agent.js'
import { createLangChainAgent } from './langchain-agent.js'

// One provider at a time (AI_PROVIDER in .env): Claude through the Anthropic SDK,
// OpenAI and Gemini through their OpenAI-compatible Chat Completions API.
export const aiEnabled = config.ai.enabled
export const aiProvider = config.ai.provider
const MODEL = config.ai.model
const client = aiEnabled && aiProvider === 'anthropic' ? new Anthropic() : null
const compat = aiEnabled && aiProvider !== 'anthropic' ? createCompatClient({ provider: aiProvider, apiKey: config.ai.apiKey, model: MODEL, fallbackModel: config.ai.fallbackModel }) : null
// The assistant's agent loop runs on LangChain when the provider is Gemini.
const langchain = aiEnabled && aiProvider === 'gemini' ? createLangChainAgent({ apiKey: config.ai.apiKey, model: MODEL, fallbackModel: config.ai.fallbackModel }) : null

// If the model declines a request, the API retries it on a fallback model chosen
// by refusal category. Set AI_FALLBACKS=off in .env to disable.
const FALLBACK = process.env.AI_FALLBACKS === 'off' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }

function ensureAI() {
  if (!aiEnabled) throw httpError(503, `AI is not configured yet. Add ${config.ai.keyVar} to the .env file and restart the server.`)
}

function textOf(message) {
  return message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
}

function assertNotRefused(message) {
  if (message.stop_reason === 'refusal') {
    throw httpError(422, 'The AI could not help with this request. Please rephrase it.')
  }
}

// Turns SDK errors into messages the staff can act on.
async function callAI(fn) {
  ensureAI()
  try {
    return await fn()
  } catch (error) {
    if (error.status && !(error instanceof Anthropic.APIError)) throw error
    if (error instanceof Anthropic.AuthenticationError) throw httpError(503, 'The ANTHROPIC_API_KEY is invalid. Check .env (a system-wide ANTHROPIC_API_KEY variable takes priority over .env).')
    if (error instanceof Anthropic.PermissionDeniedError) throw httpError(503, 'This API key is not allowed to use the configured AI model.')
    if (error instanceof Anthropic.RateLimitError) throw httpError(429, 'AI is busy right now (rate limit). Please try again in a minute.')
    if (error instanceof Anthropic.BadRequestError) {
      console.error('[ai] bad request:', error.message)
      throw httpError(502, 'The AI request was rejected. Check the server log for details.')
    }
    if (error instanceof Anthropic.APIConnectionError) throw httpError(502, 'Could not reach the AI service. Check the internet connection.')
    if (error instanceof Anthropic.APIError) {
      console.error('[ai] API error:', error.status, error.message)
      throw httpError(502, 'The AI service had a problem. Please try again.')
    }
    throw error
  }
}

async function structured(schema, { system, prompt, effort = 'medium' }) {
  ensureAI()
  if (compat) return compat.structured(schema, { system, prompt })
  return callAI(async () => {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      ...FALLBACK,
      output_config: { effort, format: betaZodOutputFormat(schema) },
      system,
      messages: [{ role: 'user', content: prompt }],
    })
    assertNotRefused(response)
    if (!response.parsed_output) throw httpError(502, 'The AI returned an incomplete answer. Please try again.')
    return response.parsed_output
  })
}

async function plainText({ system, prompt, effort = 'low' }) {
  ensureAI()
  if (compat) return compat.plainText({ system, prompt })
  return callAI(async () => {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      ...FALLBACK,
      output_config: { effort },
      system,
      messages: [{ role: 'user', content: prompt }],
    })
    assertNotRefused(response)
    return textOf(response)
  })
}

/* ───────────────────────── Assistant (works through the ERP API) ───────────────────────── */

// The assistant never reads the database: it looks up endpoints in the API
// catalogue, reads with GET as the user, and proposes changes the user confirms
// on screen (see api-agent.js). `req` is the user's own /ai/chat request.
// options: onEvent (live steps / tokens for the streaming chat), signal (the user left),
// page ({ path, title } of the screen the user is on).
export async function assistantChat(history, req, { onEvent, signal, page } = {}) {
  const user = req.user
  const where = page?.path
    ? `\n- The user is on the screen "${String(page.title || '').slice(0, 80)}" (${String(page.path).slice(0, 120)}). "This student / this page / yahan" means that screen; a 24-character id in that path is the id of the record shown.`
    : ''
  const headers = forwardHeaders(req)
  const settings = (await apiRead(headers, '/settings')) || {}
  const wings = user.wings?.length ? user.wings : null
  const system = `You are the AI assistant inside the ERP of "${settings.instituteName || 'the institute'}", which runs a school, a college and coaching batches. You help ${user.name} (role: ${user.role}) with the whole system: students, admissions (leads), attendance, fees, exams, online tests, timetable, LMS, notices, calendar, library, transport, payroll, finance, certificates, biometric attendance, automation and more.

How you work:
- You see the ERP only through its REST API, as this user. Areas you can use: ${areaSummary(user)}.
- To read data, pick the endpoint from the READ MAP below and call api_get straight away (no lookup needed). Use find_endpoints only for changes (to see body fields) or when nothing in the map fits. Never invent names, ids or numbers; if the data isn't there, say so. If an endpoint answers 403, the user lacks access: say so.
- Ask for all the reads you need at once: several api_get calls in the same turn run in parallel. For overview questions start with /dashboard.
- Lists come with _id values; use them for /…/:id paths. Look up ids (student, batch, installment, staff…) with api_get before using them.
- To change anything, call propose_change. Nothing is changed until the user presses Confirm under your answer, so never claim a change is done; say what will happen and ask them to confirm. Before proposing, check the needed body fields with find_endpoints and fill them from real data. Propose only what the user asked for, and never add facts, dates or sentences they did not give (polishing the wording is fine).
- If several dependent changes are needed (e.g. create something, then use its new id), propose the first one and say what comes next after they confirm.
- Messages may contain lines like "[Action … confirmed and done: …]" or "[… cancelled …]": that is what happened to earlier proposals.
- Reply in the language and script the user writes in: English → English; Hinglish (Hindi in English letters) → Hinglish in English letters, never Devanagari; Hindi in Devanagari → Hindi.
- Prefer one call that returns the whole list (lists come complete unless they end with "… more not shown"), and add up totals yourself, instead of calling an endpoint once per batch. For any total, count, average or ranking use api_totals (the server adds up exactly, e.g. group_by "student", sum "balance"); never add numbers up yourself, and copy its numbers as they are. Be short and practical: small markdown tables or bullet lists, amounts in ₹ with Indian digit grouping (₹1,25,000).
- Drafted WhatsApp/SMS messages for parents or students: polite, under 60 words, signed with the institute name.
- ${wings ? `This user only manages the ${wings.join(' and ')} wing(s); the API only returns that data, so do not claim institute-wide numbers.` : 'This user can see the whole institute.'}
${settings.academicYear ? `Academic year: ${settings.academicYear}. ` : ''}${settings.attendanceThreshold ? `Attendance threshold: ${settings.attendanceThreshold}%. ` : ''}Today's date is ${ymd()}.${where}

READ MAP — GET endpoints this user may call (path ?query params — note); ":id" = a record's _id:
${readMap(user)}`

  const messages = history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-30)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }))
  if (!messages.length || messages[0].role !== 'user') throw httpError(400, 'Please type a question.')

  ensureAI()
  const { tools, proposals } = makeApiTools({ user, headers })
  const fallbackReply = 'I could not find an answer. Please try rephrasing.'
  let reply
  if (langchain) {
    reply = await langchain.runTools({ system, messages, tools, maxIterations: 12, onEvent, signal })
  } else if (compat) {
    reply = await compat.runTools({ system, messages, tools, maxIterations: 12 })
  } else {
    reply = await callAI(async () => {
      const final = await client.beta.messages.toolRunner({
        model: MODEL,
        max_tokens: 16000,
        max_iterations: 12,
        ...FALLBACK,
        output_config: { effort: 'medium' },
        system,
        tools: tools.map((t) => betaZodTool(t)),
        messages,
      })
      assertNotRefused(final)
      return textOf(final)
    })
  }
  return {
    reply: reply || (proposals.length ? 'Please check the change below and press Confirm.' : fallbackReply),
    actions: proposals,
  }
}


/* ───────────────────────── Generators ───────────────────────── */

const PaperSchema = z.object({
  title: z.string(),
  instructions: z.array(z.string()),
  sections: z.array(z.object({
    name: z.string().describe('e.g. "Section A - Multiple Choice"'),
    marksEach: z.number(),
    questions: z.array(z.object({
      question: z.string(),
      options: z.array(z.string()).describe('Four options for MCQ, empty array otherwise'),
      answer: z.string().describe('Correct option / model answer / key points'),
    })),
  })),
})

export async function generatePaper({ subject, level, topics, mcq = 10, short = 5, long = 3, difficulty = 'medium', language = 'English', totalMarks }) {
  const prompt = `Create a question paper.
Subject: ${subject}
Class / course / exam level: ${level}
Topics / syllabus: ${topics || 'full syllabus appropriate for the level'}
Difficulty: ${difficulty}
Language: ${language}
Sections: ${mcq} multiple-choice questions (4 options each), ${short} short-answer questions, ${long} long-answer questions. Skip any section whose count is 0.
${totalMarks ? `Total marks should add up to ${totalMarks}.` : ''}
Include an answer key (the "answer" field) for every question. Questions must be original, unambiguous and match the level (CBSE/State board style for school, university style for college, JEE/NEET/competitive style for coaching).`
  return structured(PaperSchema, {
    system: 'You are an experienced Indian teacher and paper-setter. You write accurate, syllabus-aligned question papers.',
    prompt,
    effort: 'medium',
  })
}

const McqSchema = z.object({
  questions: z.array(z.object({
    q: z.string(),
    options: z.array(z.string()).describe('Exactly four options'),
    answer: z.number().int().describe('Index (0-3) of the correct option'),
    explanation: z.string().describe('One or two lines explaining the answer'),
  })),
})

export async function generateMcqs({ subject, level, topic, count = 10, difficulty = 'medium', language = 'English' }) {
  const out = await structured(McqSchema, {
    system: 'You are an expert coaching-institute faculty member who writes high-quality MCQs for online tests.',
    prompt: `Write ${count} multiple-choice questions.
Subject: ${subject}
Level: ${level}
Topic: ${topic}
Difficulty: ${difficulty}
Language: ${language}
Each question has exactly four options and exactly one correct answer. Vary which option is correct. Double-check every answer.`,
    effort: 'medium',
  })
  // Keep only well-formed questions.
  return out.questions.filter((q) => q.options?.length === 4 && q.answer >= 0 && q.answer < 4)
}

const RemarksSchema = z.object({
  remarks: z.array(z.object({ admissionNo: z.string(), remark: z.string() })),
})

export async function generateRemarks({ examName, batchName, rows }) {
  const out = await structured(RemarksSchema, {
    system: 'You are a caring class teacher writing report-card remarks. Each remark is 1-2 sentences (max 30 words), specific to the student\'s subject scores and attendance, encouraging, and mentions one concrete area to improve when needed. No names in the remark.',
    prompt: `Exam: ${examName} — ${batchName}\nWrite one remark per student (use the admissionNo exactly as given).\n\n${JSON.stringify(rows)}`,
    effort: 'low',
  })
  return out.remarks
}

export async function answerDoubt({ question, subject, level }) {
  return plainText({
    system: `You are a patient tutor for a ${level || 'school/college/coaching'} student in India. Explain step by step in simple words, using the same language as the question (English, Hindi or Hinglish). Use short paragraphs, numbered steps and plain-text formulas. End with one quick practice question.`,
    prompt: `${subject ? `Subject: ${subject}\n` : ''}Doubt: ${question}`,
    effort: 'low',
  })
}

export async function riskActionPlan(entry) {
  return plainText({
    system: 'You are an academic counsellor at an Indian institute. Write a short, practical intervention plan.',
    prompt: `Student risk data:\n${JSON.stringify(entry)}\n\nWrite: 1) a two-line summary of the problem, 2) three concrete actions for the teacher/counsellor this week, 3) a polite WhatsApp message (max 60 words) to the parent in Hinglish.`,
    effort: 'low',
  })
}

const LeadMessageSchema = z.object({ message: z.string(), tip: z.string().describe('One-line advice for the counsellor') })

export async function leadMessage(lead, instituteName, language = 'Hinglish') {
  return structured(LeadMessageSchema, {
    system: 'You are an admissions counsellor writing WhatsApp follow-ups for an Indian education institute. Friendly, short (max 60 words), no pressure tactics, one clear next step (visit, free demo class, call back).',
    prompt: `Institute: ${instituteName}\nLanguage: ${language}\nLead: ${JSON.stringify({ name: lead.name, course: lead.course, source: lead.source, status: lead.status, notes: lead.notes, history: lead.followUps?.map((f) => f.note) })}`,
    effort: 'low',
  })
}

const NoticeSchema = z.object({ title: z.string(), body: z.string() })

export async function draftNotice({ points, audience, language = 'English' }, instituteName) {
  return structured(NoticeSchema, {
    system: 'You write clear, polite official notices for an Indian school/college/coaching institute.',
    prompt: `Institute: ${instituteName}\nAudience: ${audience}\nLanguage: ${language}\nWrite a notice from these points:\n${points}`,
    effort: 'low',
  })
}
