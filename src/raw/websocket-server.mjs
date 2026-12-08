// Server side of RFC 6455 for text messages, on top of node:http's upgrade event.
// Fragmented frames are refused: every message of this protocol fits one frame.
import { createHash } from 'node:crypto'

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD = 64 * 1024
const OPCODE_TEXT = 0x1
const OPCODE_CLOSE = 0x8
const OPCODE_PING = 0x9
const OPCODE_PONG = 0xa

export function acceptWebSocket(request, socket, { onMessage, onClose }) {
  const key = request.headers['sec-websocket-key']
  if (request.headers.upgrade?.toLowerCase() !== 'websocket' || !key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    return null
  }
  const accept = createHash('sha1').update(key + HANDSHAKE_GUID).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  socket.setNoDelay(true)

  const writeFrame = (opcode, payload) => {
    if (socket.destroyed) return
    const length = payload.length
    const header =
      length < 126 ? Buffer.from([0x80 | opcode, length])
        : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
          : Buffer.concat([Buffer.from([0x80 | opcode, 127]), bigEndian64(length)])
    socket.write(Buffer.concat([header, payload]))
  }

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    writeFrame(OPCODE_CLOSE, Buffer.alloc(0))
    socket.end()
    onClose()
  }

  let buffer = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const final = (buffer[0] & 0x80) !== 0
      const opcode = buffer[0] & 0x0f
      const masked = (buffer[1] & 0x80) !== 0
      let length = buffer[1] & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      // Clients must mask every frame (RFC 6455 section 5.1).
      if (!final || !masked || length > MAX_PAYLOAD) return close()
      if (buffer.length < offset + 4 + length) return
      const mask = buffer.subarray(offset, offset + 4)
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length))
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      buffer = buffer.subarray(offset + 4 + length)

      if (opcode === OPCODE_TEXT) onMessage(payload.toString())
      else if (opcode === OPCODE_PING) writeFrame(OPCODE_PONG, payload)
      else if (opcode === OPCODE_CLOSE) return close()
    }
  })
  socket.on('close', () => {
    if (!closed) {
      closed = true
      onClose()
    }
  })
  socket.on('error', () => socket.destroy())

  return { send: (text) => writeFrame(OPCODE_TEXT, Buffer.from(text)), close }
}

function bigEndian64(value) {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64BE(BigInt(value))
  return bytes
}
