// The AI assistant as a LangGraph flow on LangChain + Google Gemini:
//
//   START → agent ──(tool calls)──→ tools ──→ agent … ──(answer)──→ END
//                          └─(too many steps)─→ finish ──→ END
//
// Tools are the ERP API tools from api-agent.js ({ name, description, inputSchema (zod), run, label }).
// onEvent receives live progress for the chat screen:
//   { type: 'step', text }   a tool is being used ("Reading fees…")
//   { type: 'token', text }  a piece of the answer as Gemini writes it
//   { type: 'reset' }        drop the text streamed so far (a new round or another model)
//   { type: 'status', text } waiting / switching model
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { tool } from '@langchain/core/tools'
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages'
import { Annotation, END, MessagesAnnotation, START, StateGraph } from '@langchain/langgraph'
import { httpError } from './util.js'

const CALL_TIMEOUT_MS = 90_000

// Text of a model answer or stream chunk (Gemini may return a list of parts; thoughts are skipped).
function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text' && p.text).map((p) => p.text).join('')
  return ''
}

// LangChain / Gemini errors → messages the staff can act on.
function friendly(error) {
  const status = error.status ?? error.response?.status ?? error.cause?.status
  const detail = String(error.message || '')
  console.error('[ai] LangChain/Gemini error:', status || '', detail.slice(0, 300))
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return httpError(504, 'Gemini took too long to answer. Please try again.')
  if (/per day/i.test(detail)) return httpError(429, 'Gemini\'s free daily quota for this API key is used up (it resets in about a day). Enable billing on the key in Google AI Studio for regular use.')
  if (status === 429 || /quota|rate limit|429/i.test(detail)) return httpError(429, 'Gemini is busy or the free quota is used up. Please try again in a minute.')
  if (status === 401 || status === 403 || /API key/i.test(detail)) return httpError(503, 'The GEMINI_API_KEY is invalid or not allowed to use this model. Check .env.')
  if (status === 404 || /not found/i.test(detail)) return httpError(503, 'The Gemini model in .env is not available for this key. Change GEMINI_MODEL.')
  if (status >= 500 || /overloaded|high demand|503/i.test(detail)) return httpError(503, 'Gemini is overloaded right now. Please try again in a minute.')
  if (/fetch failed|ENOTFOUND|ECONNRESET/i.test(detail)) return httpError(502, 'Could not reach Gemini. Check the internet connection.')
  return httpError(502, 'The AI request failed. Check the server log for details.')
}

// Overloaded (503), out of quota (429) or too slow: worth trying the other model.
const switchable = (error) => {
  const status = error.status ?? error.response?.status
  return status === 429 || status >= 500 || error.name === 'TimeoutError' || error.name === 'AbortError' || /high demand|overloaded|quota|deadline/i.test(String(error.message))
}

// "Please retry in 21h26m3.4s" / "retry in 4.8s" → milliseconds (null if not given).
function retryDelayMs(error) {
  const text = String(error.message).match(/retry in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i)?.[1]
  if (!text) return null
  const part = (unit) => Number(text.match(new RegExp(`([\\d.]+)${unit}`))?.[1] || 0)
  const ms = (part('h') * 3600 + part('m') * 60 + part('s')) * 1000
  return ms || null
}

// Which Gemini quota a 429 hit, e.g. "GenerateRequestsPerDayPerProjectPerModel-FreeTier".
const quotaOf = (error) => (error.errorDetails || []).find((d) => d?.violations)?.violations?.[0]?.quotaId

// Graph state: the conversation plus how many tool rounds have run.
const AgentState = Annotation.Root({
  ...MessagesAnnotation.spec,
  rounds: Annotation({ reducer: (a, b) => a + b, default: () => 0 }),
})

export function createLangChainAgent({ apiKey, model, fallbackModel }) {
  // No blind retries: a busy model goes straight to the other one (it has its own quota).
  const chat = (name) => new ChatGoogleGenerativeAI({ model: name, apiKey, temperature: 0.2, maxOutputTokens: 8192, maxRetries: 0 })
  const models = [...new Set([model, fallbackModel].filter(Boolean))]
  // A model that just failed as busy is skipped for a while, so every step of the
  // flow doesn't wait for it again (shared by all chats on this server).
  const busyUntil = new Map()
  const BUSY_MS = 5 * 60_000

  // build(modelName) → runnable. Tries the models, the one free soonest first. When all
  // are over the per-minute quota and Gemini says to retry within 30 s, waits once.
  // `config` is the graph node's config, so LangGraph can stream the tokens.
  async function invoke(build, messages, { config = {}, signal, onEvent = () => {} } = {}, waited = false) {
    const now = Date.now()
    const busyFor = (name) => Math.max(0, (busyUntil.get(name) || 0) - now)
    const order = [...models].sort((a, b) => busyFor(a) - busyFor(b))
    let lastError
    let wait = Infinity
    for (const name of order) {
      try {
        const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS)
        return await build(name).invoke(messages, { ...config, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      } catch (error) {
        if (signal?.aborted) throw error // the user left; stop quietly
        onEvent({ type: 'reset' })
        const status = error.status ?? error.response?.status
        // A retired model (404) is skipped for a day; keep the more useful error to show.
        if (status === 404) {
          busyUntil.set(name, Date.now() + 24 * 3600_000)
          console.warn(`[ai] Gemini model ${name} is not available for this key - change it in .env`)
          lastError ??= error
          continue
        }
        lastError = error
        if (!switchable(error)) break
        // 429: Gemini says when to retry ("retry in 4.8s" for the per-minute limit,
        // "retry in 21h26m3s" when the daily one is used up). Skip the model that long
        // (at most an hour). Overloaded (503) or too slow: skip it a few minutes.
        const retryIn = retryDelayMs(error)
        busyUntil.set(name, Date.now() + (status === 429 ? Math.min(retryIn || 60_000, 3600_000) : BUSY_MS))
        if (status === 429) console.warn(`[ai] Gemini ${name} quota hit (${quotaOf(error) || 'rate limit'}) - free again in ${Math.round((retryIn || 60_000) / 1000)}s`)
        if (status === 429 && retryIn) wait = Math.min(wait, retryIn)
        if (name !== order.at(-1)) {
          console.warn(`[ai] Gemini ${name} busy (${status || error.name}) - using the other model`)
          onEvent({ type: 'status', text: 'Gemini is busy - trying the other model…' })
        }
      }
    }
    if (!waited && wait <= 30_000) {
      console.warn(`[ai] Gemini quota per minute reached - waiting ${Math.ceil(wait / 1000)}s`)
      onEvent({ type: 'status', text: `Gemini's per-minute limit reached - waiting ${Math.ceil(wait / 1000)} s…` })
      await new Promise((resolve) => setTimeout(resolve, wait + 500))
      return invoke(build, messages, { config, signal, onEvent }, true)
    }
    throw friendly(lastError)
  }

  async function runTools({ system, messages, tools, maxIterations = 12, onEvent = () => {}, signal }) {
    const lcTools = tools.map((t) => tool(
      async (input) => {
        try {
          return String(await t.run(input))
        } catch (error) {
          return `Error: ${error.message}`
        }
      },
      { name: t.name, description: t.description, schema: t.inputSchema },
    ))
    const byName = Object.fromEntries(lcTools.map((t) => [t.name, t]))
    const labelOf = Object.fromEntries(tools.map((t) => [t.name, t.label]))
    const withTools = (name) => chat(name).bindTools(lcTools)
    const opts = (config) => ({ config, signal, onEvent })

    // agent: Gemini reads the conversation and either calls tools or answers.
    const agent = async (state, config) => {
      const answer = await invoke(withTools, [new SystemMessage(system), ...state.messages], opts(config))
      return { messages: [answer] }
    }

    // tools: runs every tool call of the last answer (through the ERP API). Calls of
    // one round are independent, so they run in parallel; results keep their order.
    const runToolCalls = async (state) => {
      const last = state.messages.at(-1)
      onEvent({ type: 'reset' })
      const results = await Promise.all(last.tool_calls.map(async (call) => {
        const target = byName[call.name]
        console.log(`[ai] step ${state.rounds + 1}: ${call.name} ${JSON.stringify(call.args || {}).slice(0, 160)}`)
        onEvent({ type: 'step', text: labelOf[call.name]?.(call.args || {}) || call.name })
        try {
          if (!target) throw new Error(`Unknown tool ${call.name}`)
          // Invoked with the whole tool call, a LangChain tool answers with a ToolMessage.
          return await target.invoke(call)
        } catch (error) {
          return new ToolMessage({ tool_call_id: call.id, name: call.name, content: `Error: ${error.message}` })
        }
      }))
      return { messages: results, rounds: 1 }
    }

    // finish: out of tool rounds - answer from what was gathered, without tools.
    const finish = async (state, config) => {
      onEvent({ type: 'reset' })
      const answer = await invoke(chat, [new SystemMessage(system), ...state.messages, new HumanMessage('Answer now with the information you already have.')], opts(config))
      return { messages: [answer] }
    }

    const route = (state) => {
      const last = state.messages.at(-1)
      if (!last?.tool_calls?.length) return END
      return state.rounds >= maxIterations ? 'finish' : 'tools'
    }

    const graph = new StateGraph(AgentState)
      .addNode('agent', agent)
      .addNode('tools', runToolCalls)
      .addNode('finish', finish)
      .addEdge(START, 'agent')
      .addConditionalEdges('agent', route, ['tools', 'finish', END])
      .addEdge('tools', 'agent')
      .addEdge('finish', END)
      .compile()

    const input = { messages: messages.map((m) => (m.role === 'user' ? new HumanMessage(m.content) : new AIMessage(m.content))) }
    let finalState = null
    // "messages" streams Gemini's tokens as they come; "values" gives the state after each step.
    const stream = await graph.stream(input, { streamMode: ['messages', 'values'], recursionLimit: maxIterations * 2 + 6, signal })
    for await (const [mode, chunk] of stream) {
      if (mode === 'values') {
        finalState = chunk
      } else if (mode === 'messages') {
        const [piece, meta] = chunk
        if (meta?.langgraph_node !== 'agent' && meta?.langgraph_node !== 'finish') continue
        if (piece?.tool_call_chunks?.length) continue
        const text = textOf(piece)
        if (text) onEvent({ type: 'token', text })
      }
    }
    return textOf(finalState?.messages?.at(-1)).trim()
  }

  return { runTools }
}
