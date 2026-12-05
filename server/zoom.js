// Zoom meetings for seminars and live classes, through a Zoom "Server-to-Server OAuth"
// app (free to create at marketplace.zoom.us → Develop → Build App). Each institute can
// save its own app's Account ID / Client ID / Client secret under Seminars → Zoom
// connection; otherwise ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET in .env
// are used. The app needs the scopes meeting:write:meeting:admin,
// meeting:update:meeting:admin, meeting:delete:meeting:admin and user:read:user:admin
// (or the classic meeting:write:admin + user:read:admin).
import { Setting } from './models.js'
import { currentTenant } from './tenancy.js'
import { httpError } from './util.js'

const env = (key) => process.env[key] || ''
const TIME_ZONE = 'Asia/Kolkata'

// The institute's own Zoom app if it saved one, else the server's.
export async function zoomCredentials() {
  const saved = (await Setting.findOne({}, 'zoom').lean())?.zoom || {}
  if (saved.accountId && saved.clientId && saved.clientSecret) return { ...saved, source: 'institute' }
  if (env('ZOOM_ACCOUNT_ID') && env('ZOOM_CLIENT_ID') && env('ZOOM_CLIENT_SECRET')) {
    return { accountId: env('ZOOM_ACCOUNT_ID'), clientId: env('ZOOM_CLIENT_ID'), clientSecret: env('ZOOM_CLIENT_SECRET'), hostEmail: env('ZOOM_HOST_EMAIL'), source: 'server' }
  }
  return null
}

// Access tokens last an hour; one is kept per app (and per institute).
const tokens = new Map()

async function accessToken(creds) {
  const key = `${currentTenant()?.code || 'main'}:${creds.accountId}:${creds.clientId}`
  const hit = tokens.get(key)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(creds.accountId)}`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}` },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) {
    throw httpError(502, `Zoom did not accept the app credentials (${body.reason || body.error || res.status}). Check the Account ID, Client ID and Client secret, and that the app is activated.`)
  }
  tokens.set(key, { token: body.access_token, until: Date.now() + (body.expires_in || 3600) * 1000 })
  return body.access_token
}

async function zoomApi(method, path, body) {
  const creds = await zoomCredentials()
  if (!creds) throw httpError(422, 'Zoom is not connected yet. Add your Zoom app under Seminars → Zoom connection.')
  const res = await fetch(`https://api.zoom.us/v2${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken(creds)}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  if (res.status === 204) return { creds, data: null }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const hint = res.status === 400 && /scope/i.test(data.message || '') ? ' Add the meeting scopes to the Zoom app and activate it again.' : ''
    throw httpError(res.status === 404 ? 404 : 502, `Zoom: ${data.message || `request failed (${res.status})`}.${hint}`)
  }
  return { creds, data }
}

// Host user: the saved host email (a licensed user on the account) or the app owner ("me").
const hostOf = (creds) => encodeURIComponent(creds.hostEmail || 'me')

function meetingBody(s) {
  return {
    topic: s.title.slice(0, 200),
    type: 2, // scheduled meeting
    start_time: `${s.date}T${s.start}:00`,
    timezone: TIME_ZONE,
    duration: s.durationMin,
    agenda: [s.speaker && `Speaker: ${s.speaker}`, s.description].filter(Boolean).join('\n\n').slice(0, 2000),
    settings: {
      join_before_host: false,
      waiting_room: true,
      mute_upon_entry: true,
      participant_video: false,
      host_video: true,
      approval_type: 2, // no registration needed
      auto_recording: s.record ? 'cloud' : 'none',
    },
  }
}

// Creates the Zoom meeting for a seminar. Returns the fields to store on it.
export async function createZoomMeeting(seminar) {
  const { data } = await zoomApi('POST', `/users/${hostOf((await zoomCredentials()) || {})}/meetings`, meetingBody(seminar))
  return { meetingId: String(data.id), joinUrl: data.join_url, startUrl: data.start_url, passcode: data.password || '', hostEmail: data.host_email || '' }
}

export async function updateZoomMeeting(meetingId, seminar) {
  await zoomApi('PATCH', `/meetings/${encodeURIComponent(meetingId)}`, meetingBody(seminar))
}

// A meeting already deleted on Zoom's side is fine.
export async function deleteZoomMeeting(meetingId) {
  try {
    await zoomApi('DELETE', `/meetings/${encodeURIComponent(meetingId)}`)
  } catch (error) {
    if (error.status !== 404) throw error
  }
}

// The host's start link expires after a couple of hours, so it is fetched fresh.
export async function freshStartUrl(meetingId) {
  const { data } = await zoomApi('GET', `/meetings/${encodeURIComponent(meetingId)}`)
  return data.start_url
}

// Checks the saved credentials: gets a token and reads the host user.
export async function testZoom() {
  const { creds, data } = await zoomApi('GET', `/users/${hostOf((await zoomCredentials()) || {})}`)
  return { ok: true, source: creds.source, host: { name: [data.first_name, data.last_name].filter(Boolean).join(' '), email: data.email, type: data.type === 1 ? 'Basic (free): meetings with 3+ people end after 40 minutes' : 'Licensed' } }
}
