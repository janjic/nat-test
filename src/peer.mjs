// Runs one peer of a test run and reports how the network behaved.
// Exit code 0: a team peer exchanged messages with its partner, or a stranger
// stayed unconnected. Exit code 1: the expected outcome did not happen in time.
import Hyperswarm from 'hyperswarm'
import { decode } from './invite-code.mjs'
import DHT from 'hyperdht'

const PINGS = 3
const timeoutMs = Number(process.env.NAT_TEST_TIMEOUT_SECONDS ?? 120) * 1000
const jsonOutput = process.env.NAT_TEST_JSON === '1'

if (!process.argv[2]) {
  console.error('Usage: npm run peer -- <invite code from "npm run invite">')
  process.exit(2)
}
const invite = decode(process.argv[2])
const stranger = invite.allowed === null
const allowed = new Set(invite.allowed ?? [])
const keyPair = DHT.keyPair(Buffer.from(invite.seed, 'hex'))
const started = Date.now()

function report(event, data = {}) {
  const entry = { peer: invite.name, event, atMs: Date.now() - started, ...data }
  if (jsonOutput) return console.log(JSON.stringify(entry))
  const details = Object.entries(data).map(([k, v]) => `${k}=${v}`).join(' ')
  console.log(`[${(entry.atMs / 1000).toFixed(1).padStart(6)} s] ${event}${details ? ' ' + details : ''}`)
}

const short = (key) => key.toString('hex').slice(0, 12)

const swarm = new Hyperswarm({
  keyPair,
  firewall: (remotePublicKey) => {
    const rejected = !stranger && !allowed.has(remotePublicKey.toString('hex'))
    if (rejected) report('firewall rejected an unknown peer', { remote: short(remotePublicKey) })
    return rejected
  }
})

async function finish(code, message) {
  report(message)
  await swarm.destroy()
  process.exit(code)
}

swarm.on('connection', (socket, info) => {
  const remote = short(info.publicKey)
  const raw = socket.rawStream
  report('connected', {
    remote,
    address: raw ? `${raw.remoteHost}:${raw.remotePort}` : 'unknown',
    role: info.client ? 'client' : 'server',
    afterSeconds: ((Date.now() - started) / 1000).toFixed(1)
  })
  if (stranger) return finish(1, 'FAILED: the stranger got a connection, so the allow-list did not hold')

  let buffer = ''
  const rtts = []
  socket.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const message = JSON.parse(line)
      if (message.type === 'hello') report('received hello', { from: message.from, text: message.text })
      if (message.type === 'ping') socket.write(JSON.stringify({ type: 'pong', sentAt: message.sentAt }) + '\n')
      if (message.type === 'pong') {
        rtts.push(Date.now() - message.sentAt)
        if (rtts.length < PINGS) return socket.write(JSON.stringify({ type: 'ping', sentAt: Date.now() }) + '\n')
        report('round trips', { ms: rtts.join(',') })
        // The partner still needs our pongs, so the socket stays open briefly.
        setTimeout(() => finish(0, 'SUCCESS: direct encrypted connection with the team partner works'), 3000)
      }
    }
  })
  socket.on('error', (err) => report('socket error', { remote, error: err.message }))
  socket.write(JSON.stringify({ type: 'hello', from: invite.name, text: `hello from ${invite.name}` }) + '\n')
  socket.write(JSON.stringify({ type: 'ping', sentAt: Date.now() }) + '\n')
})

report('starting', { peer: invite.name, publicKey: short(keyPair.publicKey), stranger })
const discovery = swarm.join(Buffer.from(invite.topic, 'hex'), { server: true, client: true })
await discovery.flushed()
const dht = swarm.dht
report('announced on the DHT', {
  publicAddress: dht.host ? `${dht.host}:${dht.port}` : 'unknown',
  firewalled: dht.firewalled,
  natRandomizesPorts: dht.randomized
})

setTimeout(() => {
  if (stranger) finish(0, 'SUCCESS: the stranger was not let in by any team peer')
  else finish(1, 'FAILED: no connection with the team partner. See "Troubleshooting" in the README.')
}, timeoutMs)
