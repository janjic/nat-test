// Handshake and packet sealing built from node:crypto only.
//
// Each peer has a long-term Ed25519 identity and one ephemeral X25519 key per run.
// HELLO carries both public keys and an Ed25519 signature over the ephemeral key,
// bound to the room, so a relay or an on-path attacker cannot substitute its own
// ephemeral key. Both sides derive two directional AES-256-GCM keys with HKDF from
// the X25519 secret; the ephemeral keys give forward secrecy for the run.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  sign,
  verify
} from 'node:crypto'

export const HELLO = 0xa1
export const SEALED = 0xa2
const HELLO_LENGTH = 1 + 32 + 32 + 64
const COUNTER_LENGTH = 8
const TAG_LENGTH = 16
const CONTEXT = Buffer.from('nat-test raw v1')
// DER prefix of a PKCS#8 Ed25519 private key; the 32-byte seed follows it.
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

const rawPublicKey = (keyObject) => Buffer.from(keyObject.export({ format: 'jwk' }).x, 'base64url')
const okpPublicKey = (crv, raw) =>
  createPublicKey({ key: { kty: 'OKP', crv, x: Buffer.from(raw).toString('base64url') }, format: 'jwk' })

export function identityFromSeed(seedHex) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8'
  })
  return { privateKey, publicKey: rawPublicKey(createPublicKey(privateKey)) }
}

export function publicKeyOfSeed(seedHex) {
  return identityFromSeed(seedHex).publicKey.toString('hex')
}

// The rendezvous server sees only this hash, never the topic that salts the keys.
export function roomOf(topicHex) {
  return createHash('sha256').update(CONTEXT).update(Buffer.from(topicHex, 'hex')).digest()
}

export function createEphemeral() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  return { privateKey, publicKey: rawPublicKey(publicKey) }
}

export function buildHello(identity, ephemeral, room) {
  const signature = sign(null, Buffer.concat([CONTEXT, room, ephemeral.publicKey]), identity.privateKey)
  return Buffer.concat([Buffer.from([HELLO]), identity.publicKey, ephemeral.publicKey, signature])
}

export function parseHello(packet, room) {
  if (packet.length !== HELLO_LENGTH || packet[0] !== HELLO) return null
  const publicKey = Buffer.from(packet.subarray(1, 33))
  const ephemeralKey = Buffer.from(packet.subarray(33, 65))
  try {
    const valid = verify(null, Buffer.concat([CONTEXT, room, ephemeralKey]), okpPublicKey('Ed25519', publicKey), packet.subarray(65))
    return valid ? { publicKey, ephemeralKey } : null
  } catch {
    return null
  }
}

export function createSession(identity, ephemeral, hello, room) {
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: okpPublicKey('X25519', hello.ephemeralKey) })
  const localFirst = Buffer.compare(identity.publicKey, hello.publicKey) < 0
  const order = (local, remote) => (localFirst ? [local, remote] : [remote, local])
  const info = Buffer.concat([
    CONTEXT,
    ...order(identity.publicKey, hello.publicKey),
    ...order(ephemeral.publicKey, hello.ephemeralKey)
  ])
  const keys = Buffer.from(hkdfSync('sha256', shared, room, info, 64))
  const [firstToSecond, secondToFirst] = [keys.subarray(0, 32), keys.subarray(32)]
  const sendKey = localFirst ? firstToSecond : secondToFirst
  const receiveKey = localFirst ? secondToFirst : firstToSecond
  const header = Buffer.from([SEALED])
  const seenCounters = new Set()
  let nextCounter = 0n

  return {
    remoteEphemeral: hello.ephemeralKey,

    seal(message) {
      const counter = Buffer.alloc(COUNTER_LENGTH)
      counter.writeBigUInt64BE(nextCounter++)
      const cipher = createCipheriv('aes-256-gcm', sendKey, Buffer.concat([Buffer.alloc(4), counter]))
      cipher.setAAD(header)
      const body = Buffer.concat([cipher.update(JSON.stringify(message)), cipher.final()])
      return Buffer.concat([header, counter, body, cipher.getAuthTag()])
    },

    // Returns null for anything not sealed with this session's key or seen before.
    open(packet) {
      if (packet[0] !== SEALED || packet.length < 1 + COUNTER_LENGTH + TAG_LENGTH) return null
      const counter = packet.subarray(1, 1 + COUNTER_LENGTH)
      const counterKey = counter.toString('hex')
      if (seenCounters.has(counterKey)) return null
      try {
        const decipher = createDecipheriv('aes-256-gcm', receiveKey, Buffer.concat([Buffer.alloc(4), counter]))
        decipher.setAAD(header)
        decipher.setAuthTag(packet.subarray(packet.length - TAG_LENGTH))
        const plain = Buffer.concat([decipher.update(packet.subarray(1 + COUNTER_LENGTH, packet.length - TAG_LENGTH)), decipher.final()])
        seenCounters.add(counterKey)
        return JSON.parse(plain.toString())
      } catch {
        return null
      }
    }
  }
}
