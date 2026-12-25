<p align="center"><img src="assets/banner.jpg" alt="SANCTUM, private proof-of-work chain" width="100%"></p>

# SANCTUM

**A private chain whose payments stay sealed even after quantum computers arrive.**

[Website](https://sanctumchain.network) · [X](https://x.com/sanctum_chain) · [Telegram](https://t.me/sanctumchain) · Testnet

Every transfer hides the sender (ring of 16, MLSAG), the receiver (one-time keys; ML-KEM-768 capsules on `sancq1`
addresses) and the amount (Pedersen commitments + 48-bit range proofs). Argon2id proof of work, no trusted setup, no
block signers.

Receivers on quantum addresses and amounts are built to stay sealed after Q-day. Senders are not yet: the ring still
rests on elliptic curves, so a future quantum computer could point out which ring member was really spent. Perigee,
the planned upgrade, moves spend proofs to hash-based proofs.

## Why now

No quantum computer today can break the keys behind Bitcoin. The preparations for one have started (checked 24 Dec 2026):

- **Google Quantum AI**, Dec 2026: 13 linked fault-tolerant quantum computers could recover a Bitcoin private key in
  about 21 seconds, within one block time. Such machines do not exist yet.
  [arXiv:2612.13694](https://arxiv.org/abs/2612.13694)
- **Federal Reserve**, Sep 2025: upgrades can protect a ledger's security but not the privacy of what it has already
  recorded. [Harvest Now Decrypt Later](https://www.federalreserve.gov/econres/feds/harvest-now-decrypt-later-examining-post-quantum-cryptography-and-the-data-privacy-risks-for-distributed-ledger-networks.htm)
- **BlackRock**: the iShares Bitcoin Trust lists quantum computing as a risk to Bitcoin's cryptography.
  [SEC filing](https://www.sec.gov/Archives/edgar/data/0001980994/000143774926035539/ibit20260930_10q.htm)
- **NIST**, Oct 2026: RSA and elliptic-curve public keys retire by 2035; key exchange moves to ML-KEM.
  [NIST IR 8547](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf)
- **U.S. Treasury**, Aug 2026: a Quantum-Readiness Task Force for the financial sector, with a digital-assets workstream.
  [Press release](https://home.treasury.gov/news/press-releases/sb0615)
- **Coinbase**, Dec 2026: moving the bitcoin on its platform to single-use wallets, target 19 January 2027.
  [Coinbase blog](https://www.coinbase.com/blog/coinbases-product-readiness-for-post-quantum-and-other-cryptography-updates)
- **Offchain Labs**, Dec 2026: post-quantum key upgrades for Arbitrum targeted for 2027, open to Arbitrum-based chains
  such as Robinhood Chain. [The Block](https://www.theblock.co/news/ecosystems/2026-12-17-arbitrum-developer-targets-2027-for-post-quantum-upgrades-that-would-let-users-keep-their-wallet-addresses-455922)

These protect who can move a coin. No upgrade takes back what a public ledger has already shown, and that is the part
SANCTUM seals: receivers and amounts of payments to `sancq1` addresses.

One Node.js program is the node, explorer, browser wallet, faucet and miner.

```
npm install
npm start                                  # http://127.0.0.1:9350 — own chain + built-in miner + faucet
PEER=<node url> npm start                  # follow another node, verify every block locally
node tools/miner.mjs --node <url> --address <sancq1… address> --threads 4
```

| Path | What |
|---|---|
| `lib/crypto.mjs` | ristretto255, keys/addresses, one-time outputs, ML-KEM-768, MLSAG, range proofs |
| `lib/tx.mjs` | wire format, canonical encoding, build + verify transfers, block headers |
| `lib/chain.mjs` | SQLite chain state, consensus rules, LWMA difficulty, mempool, rollback |
| `lib/params.mjs` | network profiles (testnet, beta), assets, emission, amount formatting |
| `lib/qday.mjs` | the Q-Day drill: what elliptic-curve secrets open, and what stays sealed |
| `lib/ai/` | Private AI: model pieces and their Merkle proofs, the model file format, a deterministic engine, receipts |
| `models/` | `stories15m.sanm` (int8 conversion of Andrej Karpathy's stories15M, MIT, see `LICENSE-stories15M.txt`) and its manifest |
| `agent/` | the agent wallet: an MCP server with spending limits, and its command line |
| `server/` | HTTP API, built-in miner, node wallets (faucet, bridge), bridge service, peer sync |
| `contracts/` | `SanctumBridge.sol` (Robinhood Chain side of the bridge), `QuantumVault.sol` (see Quantum Vault) and their Foundry tests |
| `public/` | site: landing, the app (`/dashboard`), explorer, wallet, mine, bridge, agents, Private AI, Q-Day drill, docs, whitepaper, verify, the developer's letter |
| `tools/` | `build.mjs` (browser bundle), `genesis.mjs` (multi-asset reserve), `miner.mjs`, `deploy-bridge.mjs`, tests below |

## Networks

| Profile | Network id | Coin | Address prefixes |
|---|---|---|---|
| `NETWORK=testnet` (default) | `sanctum-testnet-1` | tSANCQ1, 8 decimals, no value | `sanc1…` (classic), `sancq1…` (quantum) |
| `NETWORK=beta` | `sanctum-beta-1` | SANCQ1 (5 decimals) + USDG (6 decimals) | same |

The testnet genesis is 4 December 2026, 00:00 UTC. A node refuses a data folder from another genesis.

`NETWORK=beta` adds bridged assets next to SANCQ1 (today: USDG). Every output names its asset in the clear while its
amount and receiver stay sealed. A transfer moves one asset: its ring members, outputs and fee are all of that asset,
and decoys are drawn from that asset's own outputs. The coinbase pays one output per asset it collected fees in. The
reserves a bridge releases from sit in the genesis block with public amounts.

```
node tools/genesis.mjs beta --to faucet --sanc 1000000 --usdg 1000000 --split 64   # writes config/genesis-beta.json
NETWORK=beta PORT=9351 npm start                                                    # keeps its chain in data-beta/
```

## Bridge (Robinhood Chain ⇄ SANCTUM)

Deployed on Robinhood Chain at `0x31b816c95f255b9560a414A7c2b8A1521101867d` ([source verified on Blockscout](https://robinhoodchain.blockscout.com/address/0x31b816c95f255b9560a414A7c2b8A1521101867d?tab=contract)), paused until Mainnet Beta. `contracts/src/SanctumBridge.sol` holds what is locked on Robinhood Chain. `lock(token, amount, dest)`
takes the tokens (`dest` = sha256 of the receiving SANCTUM address); the node's bridge service (`server/bridge.mjs`,
run with `NETWORK=beta BRIDGE=1`) pays the same amount out of the reserve as a sealed output on SANCTUM. Coins come
back by sending them to the bridge's SANCTUM address with a sealed memo naming the Robinhood address; after the
SANCTUM confirmations the operator calls `release`, which the contract allows once per SANCTUM reference, never above
what is locked, and within a per-token daily limit. The owner can pause, set limits and name the operator; no function hands it
locked funds, but because it names the operator and sets the limits, the owner key is trusted as much as the operator key. `/bridge` is the page.

```
(cd contracts && forge install foundry-rs/forge-std --no-git)                  # once
(cd contracts && forge test)                                                   # 17 unit + fuzz tests
(cd contracts && forge test --match-contract Fork --fork-url https://robinhood-rpc.publicnode.com)   # real USDG
node tools/bridge-e2e.mjs                                                      # anvil + node, both directions, restart
node tools/bridge-ui-test.mjs                                                  # the /bridge page with an injected wallet
node tools/evm-wallet-ui-test.mjs                                              # connected wallet: signature + password, every path
```

Bridge environment: `BRIDGE_RPC`, `BRIDGE_CONTRACT`, `BRIDGE_START_BLOCK`, `BRIDGE_TOKENS` (comma list),
`BRIDGE_OPERATOR_KEY_FILE`, `BRIDGE_SEED_FILE`, `BRIDGE_RH_CONFIRMATIONS`, `BRIDGE_POLL_MS`, `GENESIS_FILE`.
Keys default to `~/.config/sanctum/`.

## Quantum Vault (Robinhood Chain)

`contracts/src/QuantumVault.sol` holds ETH and ERC-20 tokens (USDG, $SANCQ1, others within their caps) in vaults whose
funds leave only with a hash-based one-time signature: Winternitz W-OTS+ over keccak256, w = 16, 67 chains, 2,144
bytes. Elliptic-curve keys cannot move them, not the account that deposited and not the admin. Every withdrawal names
the next key, so each key signs once, and any account can send a signed withdrawal and pay its gas. The 24 words of the
vault secret are all a vault needs to come back; the key number is read from the contract. `/vault` is the page; keys
are made and used in the tab (`lib/vault.mjs`).

- A valid signature always uses up its key, even when the payout fails (a token or a receiver that refuses it): the
  funds stay and `WithdrawFailed` is emitted, so a published signature never stays usable for a second message.
- One key, one message: if a signed withdrawal does not land, send the same one again. The page keeps it and refuses to
  sign a different one with that key.
- The admin can pause new deposits and set a cap per token, nothing else: no function lets it block, delay or take a
  withdrawal. No upgrade, no sweep, no fee. Tokens sent to the contract outside `deposit` stay there; rebasing tokens
  are not supported.
- Gas on a Robinhood Chain fork: about 150,000 to 195,000 per withdrawal (2,340 bytes of calldata), plus the L1 data fee.
- On Robinhood Chain at `0x7EC01F0073fA58803D7dcb64B9443ea79B561185` since 25 Dec 2026, source verified on Blockscout. Beta caps for all vaults together:
  1,000 USDG and 0.5 ETH. New and experimental: audited internally; no outside firm has audited it yet.

```
(cd contracts && forge test --match-contract QuantumVault)   # unit + fuzz tests, and the vectors lib/vault.mjs made
node tools/vault-vectors.mjs                                 # rewrite test/fixtures/vault-vectors.json (only on purpose)
node tools/vault-e2e.mjs                                     # local anvil fork: deploy, deposit, withdraw, key change, restore
node tools/vault-ui-test.mjs                                 # the /vault page with an injected wallet (needs a local node)
node tools/deploy-vault.mjs [--go]                           # plan, then deploy with caps; deposits stay paused until --deposits open
```

## Agents

An AI agent that pays on a public chain publishes every supplier and every price. The agent wallet pays with sealed
transfers instead, from any MCP client, within limits only its person can change.

```
node agent/cli.mjs init                                   # a new wallet in ~/.sanctum-agent, shows its 24 words once
node agent/cli.mjs limits --per-payment 1 --per-day 5     # sending is off until limits are set
claude mcp add sanctum-wallet -- node "$PWD/agent/stdio.mjs"
```

Tools: `pay` (checked against the limits, `dry_run`, `payment_key` so a retry never pays twice), `request_payment` (a
fresh `sancq1` address per payer), `payment_status`, `balance`, `limits`, `history`, `my_address`, `get_test_coins`,
plus the read-only ones. No tool returns the seed or changes a limit. The seed file has no password: keep small amounts
in it, and run it as another user if the agent can run commands as you.

Reading the chain needs no wallet: `claude mcp add --transport http sanctum https://sanctumchain.network/mcp`.
Environment: `SANCTUM_NODE`, `SANCTUM_AGENT_DIR`. Page: [/agents](https://sanctumchain.network/agents).

## Q-Day drill

[/qday](https://sanctumchain.network/qday) makes sixteen payments in the browser, gives away every elliptic-curve secret
of the receiving wallet and shows which ones open: all of those to the classic address, none of those to the quantum
one. The sender is not part of it: the ring rests on elliptic curves until Perigee. Code: `lib/qday.mjs`.

The same page checks a Robinhood Chain or Ethereum account, live from public endpoints and straight from the browser:
how many transactions it has sent (each one puts its public key on chain) and, from one of their hashes, the public key
itself, rebuilt in the tab and checked against the address. Code: `lib/exposure.mjs`.

## Q-day alarm

Three public keys whose secret nobody holds, each a hash-to-curve point (RFC 9380):

| alarm | curve | what a valid signature would mean |
|---|---|---|
| `wallets` | secp256k1 | wallet keys of Bitcoin, Ethereum and Robinhood Chain can be worked out from public keys |
| `spend` | ristretto255 | SANCTUM spends can be forged and ring members pointed out |
| `supply` | ristretto255 (H) | SANCTUM amount commitments can be opened to other values |

A proof is a Schnorr signature over a short note, so firing an alarm never reveals the secret. Every node checks a
proof on its own, keeps the first valid one per key, re-checks its peer's alarms, and every page shows a fired alarm.
Silence proves nothing on its own; a fired alarm is public proof. A practice key with a published secret shows the flow.

```bash
node tools/alarm.mjs status                         # what the public node says, proofs re-checked locally
node tools/alarm.mjs practice                       # sign for the practice key and send it
node tools/alarm.mjs fire wallets <secret> "note"   # if you can sign for a real one
```

Code: `lib/alarm.mjs`, `server/alarm.mjs`. API: `GET /api/alarm`, `POST /api/alarm`.

**The q-day breaker.** A fired `spend` or `supply` alarm goes into the next block (`block.alarm`, committed in the
header root), and from that block on every node refuses transfers, so a quantum computer cannot take coins. Blocks keep
coming; rolling the block back thaws the chain. Every key comes from the 24 words through hashes, so the words alone
can prove which frozen outputs are whose (`lib/recovery.mjs`). The claim rules and the Perigee upgrade are specified in
[docs/PERIGEE.md](docs/PERIGEE.md).

## Private AI

[/ai](https://sanctumchain.network/ai) runs a small open model inside the browser tab, so what you type is never sent
anywhere. The model is stories15M by Andrej Karpathy (MIT), trained on TinyStories (Eldan and Li, Microsoft Research,
2023); SANCTUM did not train it. `tools/ai/convert.mjs` turns the original float32 checkpoint into an int8 file
(`models/stories15m.sanm`, 17.6 MB), cut into 269 pieces of 64 KB. The fingerprint of those pieces (a Merkle root,
`lib/ai/pieces.mjs`) is a rule of the network (`PARAMS.model`); blocks carry the pieces after their transfers, each with
a Merkle proof, and every node refuses a piece that does not match. The page downloads the pieces from a node, checks the
fingerprint, and writes with `lib/ai/engine.mjs`, which uses only arithmetic every JavaScript engine does the same way
(no `Math.exp`, no trigonometry), so a receipt (model, prompt, settings, seed, hash of the output) can be rerun anywhere:

```
node tools/ai/run.mjs "Once upon a time" --temperature 0
node tools/ai/run.mjs --check '<receipt json>'
```

It writes short, simple English stories for children. It does not answer questions or remember anything.

A second, larger model follows it in the blocks: **stories110M**, also by Andrej Karpathy (MIT), seven times the
parameters, 124 MB in 1,892 pieces (`PARAMS.models`; piece numbers continue after stories15M's, so every earlier block
stays valid). Its file is too large for GitHub, so rebuild it from Karpathy's checkpoint; the conversion is
reproducible and gives the same fingerprint on every machine:

```
node tools/ai/convert.mjs --model stories110M      # models/src/stories110M.bin from huggingface.co/karpathy/tinyllamas
node tools/ai/run.mjs "Once upon a time" --model stories110M
```

## Signed releases

Releases are signed with SLH-DSA-SHA2-128s (NIST FIPS 205), a hash-based signature: a computer that breaks elliptic
curves still cannot forge one. A signature covers the exact tree of one git commit: the SHA-256 of every tracked file
goes into a manifest, and the commit id plus the manifest's SHA-256 are signed. The public key is in
[`releases/KEY.txt`](releases/KEY.txt), each signature in `releases/<commit>.json` (`releases/` itself is not part of
what is signed).

```
node tools/release.mjs verify            # the commit you have checked out
node tools/release.mjs verify --all      # every signed release
```

`GET /api/releases` serves the newest signed releases, and the homepage checks their signatures in the browser against the key in this repository. Code: `lib/release.mjs`, `tools/release.mjs`.

## Tests

`npm test` (crypto, transfers, multi-asset rules, connected wallets, the Q-Day drill, the agent wallet, model pieces, the AI engine, and the attacks found in the internal audit) · `node tools/faucet-test.mjs` (end-to-end on a
running node) · `node tools/ui-test.mjs` and `node tools/send-ui-test.mjs` (real browser) ·
`node tools/beta-ui-test.mjs` (beta: faucet USDG, private USDG transfer, explorer verify) · `node tools/proof-ui-test.mjs` · `node tools/sticker-ui-test.mjs`
(the homepage live checks: node reads, release signatures in the browser, the vault on Robinhood Chain) · `node tools/crawl.mjs`
(every page at three widths).

Environment: `NETWORK`, `PORT`, `DATA_DIR`, `PUBLIC=1` (hide `/_*` work pages), `TRUST_PROXY=1` (behind a proxy), `MINER=0`,
`MINER_THREADS`, `MINER_DUTY`, `MINER_ADDRESS`, `FAUCET=0`, `FAUCET_SEED_FILE` (default `~/.config/sanctum/faucet.seed`),
`PEER`.

Testnet. tSANCQ1 has no value. $SANCQ1 is not launched yet. Audited internally; no outside audit yet. BSD-3-Clause, see `LICENSE`.
