// Invite codes of the dependency-free mode carry the rendezvous server URL as well.
import { randomBytes } from 'node:crypto'
import { publicKeyOfSeed } from './crypto.mjs'

export function createRawInvites(server) {
  const topic = randomBytes(32).toString('hex')
  const seedA = randomBytes(32).toString('hex')
  const seedB = randomBytes(32).toString('hex')
  return {
    A: { name: 'A', server, topic, seed: seedA, allowed: [publicKeyOfSeed(seedB)] },
    B: { name: 'B', server, topic, seed: seedB, allowed: [publicKeyOfSeed(seedA)] },
    C: { name: 'C', server, topic, seed: randomBytes(32).toString('hex'), allowed: null }
  }
}
