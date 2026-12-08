// Checks the dependency-free mode on this machine: the mode imports Node built-ins
// only, A and B connect directly over UDP, stranger C stays out, and A and B also
// connect through the relay when the direct path is switched off.
// It proves the mode works; it does not prove NAT traversal.
import { spawn } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encode } from '../codec.mjs'
import { createRawInvites } from './invite-code.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const modeFiles = [...(await readdir(here)).map((f) => path.join(here, f)), path.join(here, '..', 'codec.mjs')]

async function importsOnlyBuiltins() {
  for (const file of modeFiles) {
    const source = await readFile(file, 'utf8')
    for (const [, specifier] of source.matchAll(/^import .* from '([^']+)'/gm)) {
      if (!specifier.startsWith('node:') && !specifier.startsWith('.')) {
        console.log(`${path.basename(file)} imports ${specifier}`)
        return false
      }
    }
  }
  return true
}

function startServer() {
  const child = spawn(process.execPath, [path.join(here, 'server.mjs'), '0'])
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      const listening = String(chunk).split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.event === 'listening')
      if (listening) resolve({ child, url: `ws://127.0.0.1:${listening.port}` })
    })
    child.on('exit', () => reject(new Error('The rendezvous server stopped before it listened.')))
  })
}

function runPeer(label, invite, extraEnv = {}) {
  const env = { ...process.env, NAT_TEST_JSON: '1', NAT_TEST_TIMEOUT_SECONDS: '30', ...extraEnv }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, 'peer.mjs'), encode(invite)], { env })
    const events = []
    let buffer = ''
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line)
        events.push(event)
        console.log(`${label}: ${event.event}${event.path ? ` path=${event.path}` : ''}`)
      }
    })
    child.stderr.on('data', (chunk) => process.stderr.write(`${label}: ${chunk}`))
    child.on('exit', (code) => resolve({ code, events }))
  })
}

const pathOf = (run) => run.events.find((e) => e.event === 'connected')?.path
const server = await startServer()

const direct = createRawInvites(server.url)
const [a, b, c] = await Promise.all([runPeer('A', direct.A), runPeer('B', direct.B), runPeer('C', direct.C)])

const relayed = createRawInvites(server.url)
const relayEnv = { NAT_TEST_FORCE_RELAY: '1' }
const [ra, rb] = await Promise.all([runPeer('A relay', relayed.A, relayEnv), runPeer('B relay', relayed.B, relayEnv)])
server.child.kill()

const checks = [
  ['The mode imports Node built-ins only', await importsOnlyBuiltins()],
  ['A and B exchanged messages over a direct UDP path', a.code === 0 && b.code === 0 && pathOf(a) === 'direct-udp' && pathOf(b) === 'direct-udp'],
  ['C completed no handshake', c.code === 0],
  ['A team peer rejected C', [a, b].some((r) => r.events.some((e) => e.event === 'rejected a peer that is not on the allow-list'))],
  ['A and B exchanged messages through the relay', ra.code === 0 && rb.code === 0 && pathOf(ra) === 'relay' && pathOf(rb) === 'relay']
]
console.log('')
for (const [label, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
