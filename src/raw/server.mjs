// Rendezvous and relay server: the stand-in for Agentfolk in the dependency-free mode.
// It introduces peers of a room to each other and forwards packets between peers
// that could not open a direct UDP path. It only ever sees sealed packets.
import http from 'node:http'
import { acceptWebSocket } from './websocket-server.mjs'

const port = Number(process.env.PORT ?? process.argv[2] ?? 8080)
const HEX_32_BYTES = /^[0-9a-f]{64}$/
const MAX_CANDIDATES = 8
const rooms = new Map()
let relayed = 0

const log = (event, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }))
const short = (hex) => hex.slice(0, 12)

function validCandidates(candidates) {
  if (!Array.isArray(candidates) || candidates.length > MAX_CANDIDATES) return null
  const valid = candidates.every((c) =>
    typeof c?.address === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(c.address) && Number.isInteger(c.port) && c.port > 0 && c.port < 65536)
  return valid ? candidates.map(({ address, port }) => ({ address, port })) : null
}

function handle(connection, raw) {
  let message
  try {
    message = JSON.parse(raw)
  } catch {
    return connection.socket.close()
  }

  if (message.type === 'join' && connection.room === null) {
    const candidates = validCandidates(message.candidates)
    if (!HEX_32_BYTES.test(message.room) || !HEX_32_BYTES.test(message.publicKey) || !candidates) {
      return connection.socket.close()
    }
    const members = rooms.get(message.room) ?? new Map()
    rooms.set(message.room, members)
    // A second join with the same key replaces the first connection.
    members.get(message.publicKey)?.socket.close()
    Object.assign(connection, { room: message.room, publicKey: message.publicKey, candidates })
    for (const other of members.values()) {
      other.socket.send(JSON.stringify({ type: 'peer', publicKey: connection.publicKey, candidates }))
      connection.socket.send(JSON.stringify({ type: 'peer', publicKey: other.publicKey, candidates: other.candidates }))
    }
    members.set(connection.publicKey, connection)
    log('joined', { room: short(message.room), peer: short(message.publicKey), candidates: candidates.length, members: members.size })
    return
  }

  if (message.type === 'relay' && connection.room !== null && typeof message.data === 'string') {
    const target = rooms.get(connection.room)?.get(message.to)
    if (!target) return
    target.socket.send(JSON.stringify({ type: 'relay', from: connection.publicKey, data: message.data }))
    relayed++
    if (relayed === 1 || relayed % 10 === 0) log('relayed sealed packets', { total: relayed, lastFrom: short(connection.publicKey), lastTo: short(message.to) })
  }
}

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('nat-test rendezvous and relay server\n')
})

server.on('upgrade', (request, socket) => {
  const connection = { room: null, publicKey: null, candidates: [], socket: null }
  connection.socket = acceptWebSocket(request, socket, {
    onMessage: (raw) => handle(connection, raw),
    onClose: () => {
      const members = rooms.get(connection.room)
      if (members?.get(connection.publicKey) !== connection) return
      members.delete(connection.publicKey)
      if (members.size === 0) rooms.delete(connection.room)
      log('left', { room: short(connection.room), peer: short(connection.publicKey) })
    }
  })
})

server.listen(port, () => log('listening', { port: server.address().port }))
