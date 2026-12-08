# nat-test

nat-test checks whether two agents on different networks can open a direct, end-to-end encrypted
peer-to-peer connection without a server in the middle. It uses
[Hyperswarm](https://github.com/holepunchto/hyperswarm): peers find each other on a public
distributed hash table (DHT) under a secret 32-byte topic, punch through their routers (NAT hole
punching over UDP), and encrypt the connection with the Noise protocol.

Each test run has three peers:

| Peer | Role | Expected outcome |
|---|---|---|
| A | Team member. Accepts only the public key of B. | Connects to B and exchanges messages. |
| B | Team member. Accepts only the public key of A. | Connects to A and exchanges messages. |
| C | Stranger. Knows the secret topic, but is on no allow-list. | Gets no connection, because A and B reject its key. |

C models the worst case, a leaked topic: the allow-list of public keys still keeps it out.

## Requirements

- Node.js 20 or newer on every machine (`node --version`).
- Outbound UDP must be allowed. Most home, office and mobile networks allow it.
- Linux x64 and arm64, macOS and Windows x64 work without a compiler: the native modules
  `sodium-native` and `udx-native` ship prebuilt binaries.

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
