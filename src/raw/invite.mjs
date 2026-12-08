// Prints the invite codes of one dependency-free test run.
import { encode } from '../codec.mjs'
import { createRawInvites } from './invite-code.mjs'

const server = process.argv[2]
if (!/^wss?:\/\/[^\s/]+/.test(server ?? '')) {
  console.error('Usage: npm run raw:invite -- ws://<server host>:<port>')
  process.exit(2)
}
const invites = createRawInvites(server)

console.log(`Dependency-free test run created for the server ${server}.

Team peer A (this machine):
  npm run raw:peer -- ${encode(invites.A)}

Team peer B (the other machine, behind another router):
  npm run raw:peer -- ${encode(invites.B)}

Stranger C (optional, any machine): same room, on no allow-list.
  npm run raw:peer -- ${encode(invites.C)}

Each code holds the private key seed of its peer. Send it over a private channel.`)
