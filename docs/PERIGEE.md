# Perigee, the q-day breaker and recovery

This document says what in SANCTUM a quantum computer could break today, what the code already does about it, and
what the Perigee upgrade will change. Each part is marked with its status. Nothing here is a promise of a date.

| Part | Status |
|---|---|
| Q-day alarm (three keys nobody holds) | live on the testnet node, `lib/alarm.mjs` |
| Q-day breaker (a fired alarm freezes transfers) | in the code with tests (`lib/chain.mjs`, `test/breaker.test.mjs`), ships with the next node release |
| Recovery check (the 24 words prove ownership) | in the code with tests (`lib/recovery.mjs`, `test/recovery.test.mjs`) |
| Recovery claims (commit, then reveal) | specified below, not a consensus rule yet |
| Perigee (hash-based spends, full-chain anonymity) | specified below, not implemented |

## 1. What is exposed and what is not

A large quantum computer running Shor's algorithm takes discrete logarithms on elliptic curves. On SANCTUM that
reaches:

- **Ring signatures and key images** (MLSAG on ristretto255): it could find the real member of a ring of sixteen and
  forge a spend of any output.
- **The binding of amount commitments** (Pedersen, G and H on ristretto255): knowing log_G(H) it could open a
  commitment to another amount and forge range proofs, so coins could be made from nothing.

It does not reach:

- **Receivers on sancq1 addresses.** Each payment carries an ML-KEM-768 capsule (NIST FIPS 203, lattice based). The
  one-time key and the amount are derived from the capsule's secret, not from elliptic-curve Diffie–Hellman.
- **The hiding of amounts.** A Pedersen commitment hides its value whatever the computer: every value is equally
  possible for a given commitment.
- **Proof of work, block ids, Merkle roots, the AI model's fingerprint, the alarm transcript.** These are hashes
  (Argon2id, SHA-256, SHA-512). Grover's algorithm only halves their security level, which leaves SHA-256 at about
  128 bits.
- **The release signatures.** Releases are signed with SLH-DSA (NIST FIPS 205), a hash-based scheme.

## 2. The q-day breaker

Three alarm keys are points nobody knows the discrete log of (hash-to-curve outputs). A valid Schnorr signature for
the `spend` key (ristretto255) or the `supply` key (H) is therefore proof that someone can take discrete logs on
SANCTUM's curve.

Rules (in `lib/chain.mjs`):

1. A block may carry one alarm proof, `block.alarm = { alarm, note, R, s }`. Its leaf,
   `SHA-256("sanctum/alarm" ‖ JSON)`, is committed in the header's Merkle root after the transaction ids and model
   pieces, so the header format does not change.
2. The proof must check out for `spend` or `supply`. The practice key, the `wallets` key (secp256k1, other chains) and
   anything malformed are refused.
3. The block that carries it has no transfers, and from that block on no transfer is valid, in a block or in the
   mempool. Blocks keep coming: a coinbase opens to its public amount, which a quantum computer cannot fake.
4. A node that holds a fired proof puts it in its next block. A node that receives the block keeps the proof in its
   own alarm too, so the alarm and the freeze travel together.
5. Rolling the block back thaws the chain, like any other block.

Limits: the breaker only helps if whoever breaks the curve, or anyone who learns how, signs for an alarm key. A silent
attacker can steal before any alarm fires. The breaker turns a public break into a freeze instead of a free-for-all;
Perigee is what removes the exposure.

## 3. Recovery with the 24 words

Every SANCTUM key comes from the wallet's 32-byte seed through hashes: the spend and view scalars are
`Hs(domain, seed)` and the ML-KEM key is derived from `SHA-512(domain, seed)`. A quantum computer can work out the
scalars from the public keys, but not the seed behind them. Revealing the seed is a proof of ownership it cannot fake.

`lib/recovery.mjs` already does the check: given a seed and the claimed outputs, every output must scan to that wallet,
open to its amount, and have a key image that is not on chain.

Claim transactions (specified, to become a consensus rule only after review):

1. **Commit.** A transaction carrying only `c = SHA-256("sanctum/claim v1" ‖ seed ‖ new address ‖ output numbers)`.
   No fee (nobody can spend to pay one after the freeze); at most 64 per block; a commitment expires after 1,000 blocks.
2. **Reveal**, at least 10 blocks later: the seed, the output numbers and the new address. The node recomputes `c`,
   runs the recovery check, and the earliest unexpired commitment for an output wins. Someone who copies the revealed
   seed cannot redirect the claim: their commitment would be later.
3. **Payout.** One output to the new address with a public amount (it opens like a coinbase), minus a fixed fee. The
   key images of the claimed outputs are marked spent.

Limits, stated plainly:

- The revealed wallet loses its privacy. That is why the claim moves everything to a new wallet in one step.
- Outputs that a quantum attacker created for itself before the alarm cannot be told apart from honest ones. Payouts
  are therefore checked against a supply audit (public coinbases plus the bridge reserve), and an overdrawn total stops
  claims until it is resolved in public.
- Until Perigee, coins paid out by recovery are frozen again like everything else; they move freely only once
  hash-based spends exist.

## 4. Perigee

Perigee replaces the elliptic-curve parts of a spend with hash-based ones.

- **Notes in a Merkle tree.** Each output becomes a note commitment `cm = Hash(owner, value, rho, r)` appended to a
  tree of every note since Perigee began.
- **Nullifiers instead of key images.** A spend reveals `nf = Hash(nk, rho, position)`. The same note always gives the
  same nullifier, so double spends are refused, and nothing links it to the note.
- **One-time hash-based spend keys.** Each spend is authorised by a Winternitz one-time key taken from a Merkle tree of
  keys the wallet derives from its seed, the same family as SLH-DSA.
- **A transparent STARK proves it all:** the note is in the tree, the nullifier is right, the one-time key signed,
  and inputs equal outputs plus the fee. STARKs rest on hash functions only and need no trusted setup. Amounts are then
  hidden by the proof itself rather than by Pedersen commitments.
- **Receivers stay on ML-KEM-768**, as sancq1 addresses are today.
- **Full-chain anonymity.** The anonymity set is every note in the tree, not a ring of sixteen.

Open questions to settle in public before any code is final: the hash inside the proof (a STARK-friendly permutation
over a small field, with SHA-256 outside), proof size per spend (expected in the tens to low hundreds of kilobytes
before aggregation, so blocks will need aggregated or recursive proofs), proving time in a browser tab, and how
Mainnet Beta balances move over (through claims like the ones above, or the bridge).

Mainnet starts from a fresh genesis with Perigee active from the first block, after the specification, the tests and
an outside review are done. Mainnet Beta is not the final mainnet.
