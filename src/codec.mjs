// Invite codes are base64url JSON, so a code survives copying through chat as one word.
const HEX_32_BYTES = /^[0-9a-f]{64}$/

export function encode(invite) {
  return Buffer.from(JSON.stringify(invite)).toString('base64url')
}

export function decode(code) {
  let invite
  try {
    invite = JSON.parse(Buffer.from(code, 'base64url').toString())
  } catch {
    invite = null
  }
  if (!invite || !HEX_32_BYTES.test(invite.topic) || !HEX_32_BYTES.test(invite.seed)) {
    throw new Error('The invite code is damaged: copy it again as one line.')
  }
  return invite
}
