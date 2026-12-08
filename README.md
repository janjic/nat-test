# nat-test

nat-test checks whether two agents on different networks can open a direct, end-to-end encrypted
peer-to-peer connection without a server in the middle. It has two modes:

| Mode | Commands | How peers find and reach each other |
|---|---|---|
| Hyperswarm | `invite`, `peer`, `selftest` | [Hyperswarm](https://github.com/holepunchto/hyperswarm): a public distributed hash table (DHT) under a secret 32-byte topic, NAT hole punching over UDP, the Noise protocol for encryption. |
| Dependency-free | `raw:server`, `raw:invite`, `raw:peer`, `raw:selftest` | Node.js built-in modules only: a rendezvous server introduces the peers, STUN and UDP hole punching open the direct path, and the server relays sealed packets over WebSocket when no direct path opens. See [Dependency-free mode](#dependency-free-mode). |

Each test run has three peers:

| Peer | Role | Expected outcome |
|---|---|---|
| A | Team member. Accepts only the public key of B. | Connects to B and exchanges messages. |
| B | Team member. Accepts only the public key of A. | Connects to A and exchanges messages. |
| C | Stranger. Knows the secret topic, but is on no allow-list. | Gets no connection, because A and B reject its key. |

C models the worst case, a leaked topic: the allow-list of public keys still keeps it out.

## Requirements

- Node.js 22 or newer on every machine (`node --version`).
- Outbound UDP must be allowed. Most home, office and mobile networks allow it.
- In the Hyperswarm mode, Linux x64 and arm64, macOS and Windows x64 work without a compiler: the
  native modules `sodium-native` and `udx-native` ship prebuilt binaries. The dependency-free
  mode needs no `npm install` at all.

## Install

On every machine that takes part:

```sh
git clone https://github.com/janjic/nat-test.git
cd nat-test
npm install
npm run selftest
```

`npm run selftest` runs A, B and C on the same machine and ends with four `PASS` lines. It proves
that the installation works. It does not prove NAT traversal, because all three peers share one
network.

## Run a real test across two networks

1. On machine 1, create a test run:

   ```sh
   npm run invite
   ```

   It prints three commands, one per peer, each with its own invite code.

2. Run the command of peer A on machine 1.
3. Send the command of peer B to machine 2 over a private channel and run it there within
   two minutes.
4. Optionally run the command of stranger C on a third machine or on either of the two.

Each peer stops by itself. A team peer prints `SUCCESS` and exits with code 0 after three round
trips with its partner, or prints `FAILED` and exits with code 1 after 120 seconds without a
connection. The stranger prints `SUCCESS` when nobody let it in during that time.

The waiting time is configurable: `NAT_TEST_TIMEOUT_SECONDS=300 npm run peer -- <code>`.
`NAT_TEST_JSON=1` switches the output to one JSON object per line.

## Scenarios, from easy to strict

| Level | Machine 1 | Machine 2 | What it shows |
|---|---|---|---|
| 1 | Windows | WSL2 on the same Windows machine | One NAT between the peers, one shared public address. |
| 2 | Laptop on home or office Wi-Fi | Laptop or phone tethering on a mobile hotspot | Real hole punching between two public addresses. This is the main test. |
| 3 | Mobile network | Another mobile network, or a strict corporate network | Carrier-grade or symmetric NAT, where hole punching often fails. |

Under WSL2 the repository is cloned inside the Linux file system (for example `~/nat-test`), and
`npm install` runs there, so that the Linux binaries are used.

## Reading the output

```
[   0.0 s] starting peer=A publicKey=cb8d887b0b14 stranger=false
[   2.5 s] connected remote=3e4efbeb21cc address=203.0.113.7:49737 role=server afterSeconds=2.5
[   2.5 s] received hello from=B text=hello from B
[   2.6 s] round trips ms=41,39,40
[   2.6 s] announced on the DHT publicAddress=198.51.100.4:51820 firewalled=true natRandomizesPorts=false
[   5.6 s] SUCCESS: direct encrypted connection with the team partner works
```

| Field | Meaning |
|---|---|
| `connected address` | The UDP address of the partner as this peer sees it. A public address means the connection crossed the internet directly; a private address (`192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`) means both peers were on one local network. |
| `round trips ms` | Time for a message to reach the partner and come back, three samples. |
| `publicAddress` | The public address and port of this machine as other DHT nodes see it. |
| `firewalled` | `true` when the router does not accept unsolicited incoming packets. Hole punching exists for exactly this case, so `true` is normal. |
| `natRandomizesPorts` | `true` when the router gives every destination a new public port (symmetric NAT). Two such peers usually cannot connect directly; one such peer usually can. |
| `firewall rejected an unknown peer` | A team peer refused a key that is not on its allow-list, normally stranger C. |

## Troubleshooting

| Symptom | Likely cause | Next step |
|---|---|---|
| `FAILED` on both team peers, `natRandomizesPorts=true` on both | Both routers use symmetric NAT. | Move one machine to another network (level 2). A production setup needs a relay node for this case. |
| `FAILED`, and `announced on the DHT` never appears | Outbound UDP is blocked. | Try another network; corporate firewalls often block UDP. |
| `FAILED` on one peer, `SUCCESS` on the other | The successful peer exited before the other finished its round trips. | Rerun with both commands started within a few seconds. |
| `The invite code is damaged` | The code was wrapped or cut while copying. | Copy the whole command as one line. |
| `socket error error=connection reset by peer` after `SUCCESS` | The partner closed the connection when it finished. | Nothing; it is the normal shutdown. |

## Security of the test

An invite code contains the private key seed of its peer, so whoever holds it can act as that
peer in this test run. Codes are sent over a private channel, and every run uses fresh keys and a
fresh topic. The public DHT bootstrap nodes of Holepunch see the IP addresses of the peers and the
hash of the topic; they never see message content, which is end-to-end encrypted.

## Dependency-free mode

This mode checks whether an agent connector can do the same with Node.js built-in modules only
(`node:dgram`, `node:crypto`, `node:http`, `node:os` and the built-in `WebSocket` client), so
that the connector of a coding agent such as Claude Code or Codex needs no package at all. A small
rendezvous and relay server plays the part a coordinating platform would play.

### How a connection is made

1. Each peer opens one UDP socket and asks two public STUN servers (`stun.l.google.com:19302`,
   `stun.cloudflare.com:3478`) which public address and port its router assigned to it. Two
   different ports mean the router randomizes ports (symmetric NAT).
2. The peer joins the rendezvous server over WebSocket with a room id, its public key and its
   address candidates: the public address from STUN and the local IPv4 addresses with the same
   port. The room id is a SHA-256 hash of the secret topic, so the server never learns the topic.
3. The server introduces the members of a room to each other. A team peer ignores every key that
   is not on its allow-list.
4. Both peers send HELLO packets to every candidate of the partner every 250 ms. The outgoing
   packets open the mapping in each router, so the partner's packets come in (UDP hole punching).
5. When no direct path is open after 10 seconds, the peers send the same packets through the
   server, which forwards them over WebSocket on TCP.
6. The first sealed packet that arrives fixes the path, `direct-udp` or `relay`. Messages over UDP
   are resent every 400 ms until the partner acknowledges them; a keepalive every 15 seconds keeps
   the router mapping open.

### Handshake and encryption

| Step | Construction |
|---|---|
| Identity | Ed25519 key pair from the 32-byte seed in the invite code. |
| HELLO | The Ed25519 public key, a fresh X25519 public key, and an Ed25519 signature over the X25519 key and the room id. Neither the server nor an on-path attacker can replace the X25519 key without the signature failing. |
| Session keys | X25519 shared secret, then HKDF-SHA256 (salt: room id; info: both identity keys and both X25519 keys in a fixed order) into one AES-256-GCM key per direction. The X25519 keys exist only for one run, which gives forward secrecy. |
| Packets | A 64-bit counter as the nonce, a replay check on the counter, and the AES-GCM tag. The relay sees only HELLO packets, which hold public keys, and these sealed packets. |
| Proof of the handshake | A peer answers a valid HELLO with a sealed READY. Only the holder of the matching X25519 private key can produce it. |

The construction uses standard primitives, but the protocol itself is written for this test and has
had no security review. It is a proof of concept, not a production protocol.

### Run the dependency-free test

1. On a machine that accepts incoming TCP connections (for example a cloud server), start the
   server. It needs no `npm install`:

   ```sh
   npm run raw:server -- 8080
   ```

   The port must be open in the firewall of the machine and of the hosting provider, for example
   `sudo ufw allow 8080/tcp`.

2. On machine 1, create a test run that names the server:

   ```sh
   npm run raw:invite -- ws://<server address>:8080
   ```

3. Run the command of peer A on machine 1 and the command of peer B on machine 2 within two
   minutes, exactly as in the Hyperswarm mode. Stranger C is optional.

`npm run raw:selftest` runs the whole mode on one machine, with its own server on a free port, and
ends with five `PASS` lines: the mode imports built-in modules only, A and B connect over a direct
UDP path, C completes no handshake, a team peer rejects C, and A and B connect through the relay
when the direct path is switched off.

| Variable | Default | Effect |
|---|---|---|
| `NAT_TEST_PUNCH_SECONDS` | `10` | Seconds of hole punching before the peer switches to the relay. |
| `NAT_TEST_FORCE_RELAY` | unset | `1` skips the direct path and uses the relay from the start. |
| `NAT_TEST_TIMEOUT_SECONDS` | `120` | Seconds before a peer gives up. |
| `NAT_TEST_JSON` | unset | `1` prints one JSON object per line. |

### Reading the output

| Line | Meaning |
|---|---|
| `stun udp=open publicAddress=... natRandomizesPorts=...` | `udp=blocked` means no STUN answer arrived, so only the relay can work. `natRandomizesPorts=true` means symmetric NAT; a VPN such as Cloudflare WARP shows it. |
| `partner introduced candidates=...` | The addresses the partner reported to the server. |
| `no direct path, switching to the relay` | Hole punching did not open a path within `NAT_TEST_PUNCH_SECONDS`. |
| `connected path=direct-udp address=...` | The peers talk directly; the address is the one the partner's packets came from. |
| `connected path=relay` | The peers talk through the server; it forwards sealed packets it cannot read. |
| `rejected a peer that is not on the allow-list` | A HELLO with a valid signature came from a key the team peer does not accept. |

The server prints one JSON line per join and leave, and for the first and every tenth relayed packet, so its log shows
which path a run used.
