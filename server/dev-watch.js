// Development only (npm run dev): runs the API and restarts it when a file in
// server/ or shared/, or the .env file, really changes. `node --watch-path` also restarts when Windows
// merely updates a file's last-access time, and every restart reads the files
// again, so the API could keep restarting and never answer.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const DIRS = ['server', 'shared']
const IGNORE = /(^|[\\/])(uploads|node_modules)([\\/]|$)|\.log$/

const stamp = (file) => {
  try {
    const s = fs.statSync(file)
    return s.isFile() ? `${s.mtimeMs}:${s.size}` : null
  } catch {
    return 'deleted'
  }
}

// What every file looks like now, to compare each watch event against.
const stamps = new Map()
function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (IGNORE.test(file)) continue
    if (entry.isDirectory()) scan(file)
    else stamps.set(file, stamp(file))
  }
}
DIRS.forEach(scan)

let child = null
let timer = null
function start() {
  child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.js'], { stdio: 'inherit' })
  child.on('exit', (code) => {
    if (code) console.log(`[dev] API stopped (exit ${code}) - fix the error and save a file to restart it.`)
  })
}
function restart(file) {
  clearTimeout(timer)
  timer = setTimeout(() => {
    console.log(`[dev] ${file} changed - restarting the API`)
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once('exit', start)
      child.kill()
    } else {
      start()
    }
  }, 300)
}

for (const dir of DIRS) {
  fs.watch(dir, { recursive: true }, (event, name) => {
    if (!name) return
    const file = path.join(dir, name)
    if (IGNORE.test(file)) return
    const now = stamp(file)
    if (now === null || stamps.get(file) === now) return // a folder, or only read
    stamps.set(file, now)
    restart(file)
  })
}

// .env is read only at start: restart when it is saved (e.g. a new API key).
let envStamp = stamp('.env')
fs.watchFile('.env', { interval: 1000 }, () => {
  const now = stamp('.env')
  if (now === envStamp) return
  envStamp = now
  restart('.env')
})

const stop = () => {
  child?.kill()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
start()
