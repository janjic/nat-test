// Runs A, B and stranger C on this machine and checks the expected outcome.
// It proves the installation works; it does not prove NAT traversal.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encode } from './codec.mjs'
import { createInvites } from './invite-code.mjs'

const peer = path.join(path.dirname(fileURLToPath(import.meta.url)), 'peer.mjs')
const invites = createInvites()
const env = { ...process.env, NAT_TEST_JSON: '1', NAT_TEST_TIMEOUT_SECONDS: '30' }

function run(name) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [peer, encode(invites[name])], { env })
    const events = []
    child.stdout.on('data', (chunk) => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const event = JSON.parse(line)
        events.push(event)
        console.log(`${name}: ${event.event}`)
      }
    })
    child.stderr.on('data', (chunk) => process.stderr.write(`${name}: ${chunk}`))
    child.on('exit', (code) => resolve({ code, events }))
  })
}

const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(run))
const strangerRejected = [a, b].some((r) => r.events.some((e) => e.event === 'firewall rejected an unknown peer'))
const checks = [
  ['A exchanged messages with B', a.code === 0],
  ['B exchanged messages with A', b.code === 0],
  ['C got no connection', c.code === 0],
  ['A team peer firewall rejected C', strangerRejected]
]
console.log('')
for (const [label, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
