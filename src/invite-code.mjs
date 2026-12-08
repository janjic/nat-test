// An invite code carries everything one peer needs: the secret topic, its own
// key seed and the public keys it accepts. A stranger code carries the topic only.
import { randomBytes } from 'node:crypto'
import DHT from 'hyperdht'

export function publicKeyOf(seedHex) {
  return DHT.keyPair(Buffer.from(seedHex, 'hex')).publicKey.toString('hex')
}

export function createInvites() {
  const topic = randomBytes(32).toString('hex')
  const seedA = randomBytes(32).toString('hex')
  const seedB = randomBytes(32).toString('hex')
  return {
    A: { name: 'A', topic, seed: seedA, allowed: [publicKeyOf(seedB)] },
    B: { name: 'B', topic, seed: seedB, allowed: [publicKeyOf(seedA)] },
    C: { name: 'C', topic, seed: randomBytes(32).toString('hex'), allowed: null }
  }
}

export function encode(invite) {
  return Buffer.from(JSON.stringify(invite)).toString('base64url')
}

export function decode(code) {
  const invite = JSON.parse(Buffer.from(code, 'base64url').toString())
  if (!/^[0-9a-f]{64}$/.test(invite.topic) || !/^[0-9a-f]{64}$/.test(invite.seed)) {
    throw new Error('The invite code is damaged: copy it again as one line.')
  }
  return invite
}
