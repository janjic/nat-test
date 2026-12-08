// Prints the three invite codes of one test run: team peers A and B, and stranger C.
import { encode } from './codec.mjs'
import { createInvites } from './invite-code.mjs'

const invites = createInvites()

console.log(`Test run created. Each command below belongs to a different machine or network.

Team peer A (this machine):
  npm run peer -- ${encode(invites.A)}

Team peer B (the other machine, behind another router):
  npm run peer -- ${encode(invites.B)}

Stranger C (optional, any machine): knows the topic but is on no allow-list.
  npm run peer -- ${encode(invites.C)}

Each code holds the private key seed of its peer. Send it over a private channel.`)
