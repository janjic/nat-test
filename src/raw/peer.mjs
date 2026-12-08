// One peer of the dependency-free mode, built on Node built-ins only:
// STUN finds the public UDP address, the rendezvous server introduces the partner,
// both sides punch UDP holes with signed HELLO packets, and after a time-out the
// same packets travel through the server's WebSocket relay instead.
// Exit code 0: a team peer exchanged messages with its partner, or a stranger
// stayed unconnected. Exit code 1: the expected outcome did not happen in time.
import dgram from 'node:dgram'
import os from 'node:os'
import { decode } from '../codec.mjs'
import { buildHello, createEphemeral, createSession, HELLO, identityFromSeed, parseHello, roomOf, SEALED } from './crypto.mjs'
import { createStunClient, isStun, STUN_SERVERS } from './stun.mjs'

const PINGS = 3
const HELLO_INTERVAL_MS = 250
const RETRANSMIT_INTERVAL_MS = 400
const RETRANSMIT_ATTEMPTS = 15
// Most routers drop an idle UDP mapping after 30 seconds or more.
const KEEPALIVE_INTERVAL_MS = 15000
const STUN_TIMEOUT_MS = 3000
const timeoutMs = Number(process.env.NAT_TEST_TIMEOUT_SECONDS ?? 120) * 1000
const punchMs = Number(process.env.NAT_TEST_PUNCH_SECONDS ?? 10) * 1000
const forceRelay = process.env.NAT_TEST_FORCE_RELAY === '1'
const jsonOutput = process.env.NAT_TEST_JSON === '1'

if (!process.argv[2]) {
  console.error('Usage: npm run raw:peer -- <invite code from "npm run raw:invite">')
  process.exit(2)
}
if (typeof WebSocket !== 'function') {
  console.error('This mode needs Node.js 22 or newer: it uses the built-in WebSocket client.')
  process.exit(2)
}

const invite = decode(process.argv[2])
if (typeof invite.server !== 'string') {
  console.error('This code belongs to the Hyperswarm mode: run it with "npm run peer".')
  process.exit(2)
}
const stranger = invite.allowed === null
const allowed = new Set(invite.allowed ?? [])
const identity = identityFromSeed(invite.seed)
const me = identity.publicKey.toString('hex')
const room = roomOf(invite.topic)
const ephemeral = createEphemeral()
const hello = buildHello(identity, ephemeral, room)
const started = Date.now()
const partners = new Map()
const rejected = new Set()

const short = (hex) => hex.slice(0, 12)
const seconds = () => ((Date.now() - started) / 1000).toFixed(1)
const addressOf = (c) => `${c.address}:${c.port}`

function report(event, data = {}) {
  const entry = { peer: invite.name, event, atMs: Date.now() - started, ...data }
  if (jsonOutput) return console.log(JSON.stringify(entry))
  const details = Object.entries(data).map(([k, v]) => `${k}=${v}`).join(' ')
  console.log(`[${(entry.atMs / 1000).toFixed(1).padStart(6)} s] ${event}${details ? ' ' + details : ''}`)
}

const udp = dgram.createSocket('udp4')
const stun = createStunClient(udp)
udp.on('message', (packet, info) => {
  if (isStun(packet)) return stun.handle(packet)
  receive(packet, { kind: 'udp', address: info.address, port: info.port })
})
udp.on('error', (err) => report('udp error', { error: err.message }))
await new Promise((resolve) => udp.bind(0, resolve))
const localPort = udp.address().port

report('starting', { peer: invite.name, publicKey: short(me), stranger, forceRelay })

const mapped = (await Promise.all(STUN_SERVERS.map((s) => stun.request(s.host, s.port, STUN_TIMEOUT_MS)))).filter(Boolean)
report('stun', {
  udp: mapped.length > 0 ? 'open' : 'blocked',
  publicAddress: mapped[0] ? addressOf(mapped[0]) : 'unknown',
  natRandomizesPorts: mapped.length === 2 ? mapped[0].port !== mapped[1].port : 'unknown'
})

const hostCandidates = Object.values(os.networkInterfaces()).flat()
  .filter((i) => i.family === 'IPv4' && !i.internal)
  .map((i) => ({ address: i.address, port: localPort }))
const candidates = forceRelay ? [] : [...mapped.slice(0, 1), ...hostCandidates].slice(0, 8)

const ws = new WebSocket(invite.server)
ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ type: 'join', room: room.toString('hex'), publicKey: me, candidates }))
  report('joined the rendezvous server', { server: invite.server, candidates: candidates.map(addressOf).join(',') || 'none' })
})
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.type === 'peer') announced(message.publicKey, message.candidates)
  if (message.type === 'relay') receive(Buffer.from(message.data, 'base64'), { kind: 'relay', from: message.from })
})
ws.addEventListener('error', () => report('rendezvous server unreachable', { server: invite.server }))
ws.addEventListener('close', () => report('rendezvous connection closed'))

function partnerFor(publicKey) {
  let partner = partners.get(publicKey)
  if (partner) return partner
  partner = { publicKey, candidates: [], session: null, path: null, useRelay: forceRelay, nextSeq: 0, pending: new Map(), delivered: new Set(), rtts: [] }
  partners.set(publicKey, partner)
  partner.helloTimer = setInterval(() => sendHello(partner), HELLO_INTERVAL_MS)
  setTimeout(() => {
    if (partner.path || partner.useRelay) return
    partner.useRelay = true
    report('no direct path, switching to the relay', { remote: short(publicKey), afterSeconds: seconds() })
  }, punchMs)
  return partner
}

function announced(publicKey, remoteCandidates) {
  if (!stranger && !allowed.has(publicKey)) {
    return report('rendezvous introduced an unknown peer, ignored', { remote: short(publicKey) })
  }
  const partner = partnerFor(publicKey)
  partner.candidates = remoteCandidates
  report('partner introduced', { remote: short(publicKey), candidates: remoteCandidates.map(addressOf).join(',') || 'none' })
}

function sendHello(partner) {
  if (!partner.useRelay) for (const c of partner.candidates) udp.send(hello, c.port, c.address)
  else relay(partner.publicKey, hello)
}

function relay(to, packet) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'relay', to, data: packet.toString('base64') }))
}

function sendVia(partner, via, packet) {
  if (via.kind === 'udp') udp.send(packet, via.port, via.address)
  else relay(partner.publicKey, packet)
}

function receive(packet, via) {
  if (packet[0] === HELLO) return receiveHello(packet, via)
  if (packet[0] !== SEALED) return
  const candidates = via.kind === 'relay' ? [partners.get(via.from)] : [...partners.values()]
  for (const partner of candidates) {
    const message = partner?.session?.open(packet)
    if (message) return receiveSealed(partner, message, via)
  }
}

function receiveHello(packet, via) {
  const remoteHello = parseHello(packet, room)
  if (!remoteHello) return
  const remote = remoteHello.publicKey.toString('hex')
  if (remote === me || (via.kind === 'relay' && via.from !== remote)) return
  if (!stranger && !allowed.has(remote)) {
    if (!rejected.has(remote)) report('rejected a peer that is not on the allow-list', { remote: short(remote), via: via.kind })
    rejected.add(remote)
    return
  }
  const partner = partnerFor(remote)
  if (!partner.session) partner.session = createSession(identity, ephemeral, remoteHello, room)
  else if (!partner.session.remoteEphemeral.equals(remoteHello.ephemeralKey)) return
  // Only a holder of our ephemeral key can answer READY, so READY proves the handshake.
  sendVia(partner, via, partner.session.seal({ t: 'ready' }))
}

function receiveSealed(partner, message, via) {
  if (!partner.path) connected(partner, via)
  if (message.t === 'ack') {
    clearInterval(partner.pending.get(message.seq))
    partner.pending.delete(message.seq)
  }
  if (message.t === 'msg') {
    sendVia(partner, partner.path, partner.session.seal({ t: 'ack', seq: message.seq }))
    if (partner.delivered.has(message.seq)) return
    partner.delivered.add(message.seq)
    deliver(partner, message.body)
  }
}

function connected(partner, via) {
  partner.path = via
  clearInterval(partner.helloTimer)
  report('connected', {
    remote: short(partner.publicKey),
    path: via.kind === 'udp' ? 'direct-udp' : 'relay',
    address: via.kind === 'udp' ? addressOf(via) : invite.server,
    afterSeconds: seconds()
  })
  if (stranger) return finish(1, 'FAILED: the stranger completed a handshake, so the allow-list did not hold')
  if (via.kind === 'udp') {
    setInterval(() => sendVia(partner, partner.path, partner.session.seal({ t: 'keepalive' })), KEEPALIVE_INTERVAL_MS).unref()
  }
  send(partner, { type: 'hello', from: invite.name, text: `hello from ${invite.name}` })
  send(partner, { type: 'ping', sentAt: Date.now() })
}

// Over UDP a message is resent until the partner acknowledges it; the relay runs on TCP.
function send(partner, body) {
  const seq = partner.nextSeq++
  const transmit = () => sendVia(partner, partner.path, partner.session.seal({ t: 'msg', seq, body }))
  transmit()
  if (partner.path.kind !== 'udp') return
  let attempts = 1
  const timer = setInterval(() => {
    if (attempts++ >= RETRANSMIT_ATTEMPTS) {
      clearInterval(timer)
      return report('message lost', { seq })
    }
    transmit()
  }, RETRANSMIT_INTERVAL_MS)
  partner.pending.set(seq, timer)
}

function deliver(partner, body) {
  if (body.type === 'hello') report('received hello', { from: body.from, text: body.text })
  if (body.type === 'ping') send(partner, { type: 'pong', sentAt: body.sentAt })
  if (body.type === 'pong') {
    partner.rtts.push(Date.now() - body.sentAt)
    if (partner.rtts.length < PINGS) return send(partner, { type: 'ping', sentAt: Date.now() })
    report('round trips', { ms: partner.rtts.join(',') })
    // The partner may still need our pongs and acknowledgements, so the peer stays briefly.
    setTimeout(() => finish(0, `SUCCESS: encrypted connection with the team partner works over ${partner.path.kind === 'udp' ? 'a direct UDP path' : 'the relay'}`), 3000)
  }
}

function finish(code, message) {
  report(message)
  ws.close()
  udp.close()
  process.exit(code)
}

setTimeout(() => {
  if (stranger) finish(0, 'SUCCESS: no team peer completed a handshake with the stranger')
  else finish(1, 'FAILED: no connection with the team partner. See "Troubleshooting" in the README.')
}, timeoutMs)
