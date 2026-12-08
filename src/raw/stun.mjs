// Minimal STUN binding client (RFC 5389), IPv4 only: asks a public STUN server
// which address and port the router assigned to this UDP socket.
import { randomBytes } from 'node:crypto'

const MAGIC_COOKIE = 0x2112a442
const BINDING_REQUEST = 0x0001
const MAPPED_ADDRESS = 0x0001
const XOR_MAPPED_ADDRESS = 0x0020
const IPV4 = 0x01

export const STUN_SERVERS = [
  { host: 'stun.l.google.com', port: 19302 },
  { host: 'stun.cloudflare.com', port: 3478 }
]

export function isStun(packet) {
  return packet.length >= 20 && packet.readUInt32BE(4) === MAGIC_COOKIE
}

export function createStunClient(socket) {
  const pending = new Map()

  return {
    request(host, port, timeoutMs) {
      return new Promise((resolve) => {
        const transactionId = randomBytes(12)
        const key = transactionId.toString('hex')
        const request = Buffer.alloc(20)
        request.writeUInt16BE(BINDING_REQUEST, 0)
        request.writeUInt32BE(MAGIC_COOKIE, 4)
        transactionId.copy(request, 8)
        const settle = (result) => {
          clearTimeout(timer)
          pending.delete(key)
          resolve(result)
        }
        const timer = setTimeout(() => settle(null), timeoutMs)
        pending.set(key, settle)
        socket.send(request, port, host, (err) => err && settle(null))
      })
    },

    handle(packet) {
      const settle = pending.get(packet.subarray(8, 20).toString('hex'))
      if (settle) settle(mappedAddress(packet))
    }
  }
}

function mappedAddress(packet) {
  const end = Math.min(packet.length, 20 + packet.readUInt16BE(2))
  let fallback = null
  for (let offset = 20; offset + 4 <= end; ) {
    const type = packet.readUInt16BE(offset)
    const length = packet.readUInt16BE(offset + 2)
    const value = packet.subarray(offset + 4, offset + 4 + length)
    if ((type === XOR_MAPPED_ADDRESS || type === MAPPED_ADDRESS) && value.length >= 8 && value[1] === IPV4) {
      const xored = type === XOR_MAPPED_ADDRESS
      const port = value.readUInt16BE(2) ^ (xored ? MAGIC_COOKIE >>> 16 : 0)
      const ip = (value.readUInt32BE(4) ^ (xored ? MAGIC_COOKIE : 0)) >>> 0
      const address = [24, 16, 8, 0].map((shift) => (ip >>> shift) & 0xff).join('.')
      if (xored) return { address, port }
      fallback = { address, port }
    }
    // Attributes are padded to a multiple of four bytes.
    offset += 4 + Math.ceil(length / 4) * 4
  }
  return fallback
}
