# Orbit Voucher

### Pay anyone on Stellar with a link or QR code: no wallet, no app, no fees. Take it back if it goes astray.

Orbit Voucher locks XLM or USDC in a Soroban smart contract and turns it into **claim links and QR codes**. The recipient opens one, taps Face ID or a fingerprint, and gets a Stellar wallet with the money already in it. The sender can protect each link with a PIN, see who has claimed, and **cancel any unclaimed voucher at any time** to get the money back.

It works for one gift or for a payout to 100 people.

> **Status:** working end to end on Stellar **testnet**. Everything this README describes as built is in the repo and verifiable with the commands and transaction links below. Future ideas are marked clearly in [Roadmap](#roadmap). Not audited; don't use real funds.

---

## Contents

- [The problem](#the-problem)
- [The solution](#the-solution)
- [What makes it different](#what-makes-it-different)
- [Features](#features)
- [How it works](#how-it-works)
- [QR codes, PINs and who can claim](#qr-codes-pins-and-who-can-claim)
- [Security model](#security-model)
- [How to run](#how-to-run)
- [Judge walkthrough](#judge-walkthrough-about-5-minutes)
- [Verify on testnet](#verify-on-testnet)
- [Contract API](#contract-api)
- [Architecture and code layout](#architecture-and-code-layout)
- [Tests](#tests)
- [What's finished and what isn't](#whats-finished-and-what-isnt)
- [Roadmap](#roadmap)

---

## The problem

Paying someone on-chain still starts with: *"Send me your wallet address."*

For the people who most need cheap, instant payments, that's where it breaks down:

- **Most people don't have a Stellar wallet.** Asking them to install an extension, back up a 24-word phrase and buy XLM for fees, just to receive $10, loses most of them.
- **Organizers pay many people at once.** Hackathon prizes, bounty rewards, meetup speakers, community contributors, event attendees. Collecting dozens of addresses by hand is slow, and mistakes are irreversible.
- **A wrong or leaked payment is gone forever.** A transfer to the wrong address, or a gift link posted in the wrong chat, can't be undone.
- **Unclaimed money gets stuck.** If a recipient never shows up, the sender has no clean way to get the money back.

So organizers fall back to PayPal, bank transfers or gift cards, and Stellar loses exactly the users it's built for.

## The solution

**Lock the money first. Let people claim it in the browser later.**

| Without Orbit Voucher | With Orbit Voucher |
|---|---|
| Collect a wallet address from each person | Send each person a link or QR code |
| Recipient installs a wallet and saves a seed phrase | Recipient taps Face ID; a passkey **is** the wallet |
| Recipient needs XLM for fees | Fees are sponsored by a relayer |
| Wrong address = money lost | Sender can **cancel** any unclaimed voucher, at any time |
| No-shows = money stuck | Unclaimed money returns after expiry, for a whole batch in one call |
| No idea who got paid | Live dashboard reads every voucher's status from the contract |

**Who it's for:**

- **Hackathon, bounty and grant organizers** paying many winners or contributors.
- **Community and DAO managers** rewarding helpers, moderators and ambassadors.
- **Event hosts** handing out QR cards: "scan to claim your 5 USDC".
- **Anyone** sending a first payment or a gift to someone new to crypto.

## What makes it different

1. **The link is a cryptographic key, not a password to a server.** Each voucher has its own one-time Ed25519 key. The contract stores only the public half; the secret half lives only in the link. No server, database or custodian holds the money or the keys.
2. **A claim can't be redirected.** The recipient's signature covers the voucher ID *and their own wallet address*. If someone copies a claim in flight and swaps in their address, the contract rejects it. A cross-language test proves the browser and the contract build byte-identical messages.
3. **Wallet onboarding is the claim.** The recipient gets a real Stellar smart account (Smart Account Kit passkey wallet) as part of claiming. No extension, no seed phrase, no XLM for fees.
4. **Payments can be undone until they're claimed.** The sender can cancel any open voucher before or after expiry. A leaked link becomes worthless the moment it's cancelled.
5. **Batch payouts with a live on-chain dashboard.** Up to 100 recipients, 20 vouchers per transaction with a single token transfer each, live status from the contract, and one-click "take back everything unclaimed".
6. **Two-channel security when you want it.** Each link can be sealed with a PIN (one per person, or one for the whole event). Send the link one way and the PIN another, and a leaked link alone can't be claimed.
7. **Built on what Stellar shipped in 2026:** Smart Account Kit passkey accounts, a relayer for sponsored fees, Soroban `#[contractevent]` events, and on-chain Ed25519 verification.

## Features

**Sender**
- Passkey wallet: create or reconnect with Face ID, Touch ID, Windows Hello or a phone. It's funded automatically on testnet.
- **Single voucher:** amount, asset (XLM or testnet USDC), expiry (1 minute to 30 days), optional PIN. You get a QR code and a link.
- **Batch payout:** paste `label, amount` rows (up to 100). There's a live preview of the total, transaction count and passkey approvals, with clear errors for bad lines.
- **Claim protection per batch:** a unique 12-digit PIN per person (recommended), one shared PIN for everyone, or no PIN.
- **Dashboard:** live status for every voucher (Open, Expired, Claimed, Cancelled, Refunded), totals claimed, returned and still locked, and transaction links.
- **Per-row actions:** copy link, show QR code, cancel.
- **Take back all unclaimed:** one approval per 20 vouchers, before or after expiry.
- **Exports:** a links CSV for mail merge, and a *separate* PINs CSV for a second channel (SMS or chat). PINs never appear in the links file.
- **Single voucher "Take back now":** cancel at any time before it's claimed.

**Recipient**
- Opens a link or scans a QR code and **sees the amount and status straight from the contract before doing anything**. No wallet is needed to look.
- Creates a passkey wallet in one tap, enters the PIN if there is one, and claims. There's a link to the transaction.
- Clear messages for claimed, cancelled, refunded or expired vouchers.

**Contract**
- Escrow for any Stellar token contract (the UI offers XLM and testnet USDC).
- `create`, `create_batch`, `claim`, `cancel`, `cancel_batch`, `refund`, `refund_batch`, `get_voucher`, `get_vouchers`.
- Explicit status (`Open`, `Claimed`, `Refunded`, `Cancelled`), typed errors, and events for every state change.

## How it works

```
 SENDER (passkey wallet)              SOROBAN CONTRACT                       RECIPIENT
 ───────────────────────              ────────────────                       ─────────
 1. Browser creates a one-time
    key pair per voucher
    (and seals it with a PIN, if chosen)

 2. create / create_batch  ────────▶  stores { sponsor, token, amount,
    (amounts + public keys)           expiry, public claim key, Open }
                                      pulls the total in ONE transfer
                                      emits voucher_created

 3. Link / QR:  …/#claim?id=…&key=…  ─── sent privately (email, chat, card) ───▶  4. Opens it: page reads the voucher
    (secret sits after "#": never                                                    from the contract, no wallet needed
     sent to any server)
                                                                                  5. One tap: passkey wallet created
                                                                                  6. (Enters PIN → unlocks the key)
                                                                                     Signs "voucher id + MY address"
                                      ◀──────────────────── claim(id, recipient, signature)
                                      checks the signature against the
                                      stored public key, marks Claimed,
                                      pays the recipient, emits voucher_claimed

 7a. Any time before it's claimed:
     cancel / cancel_batch  ───────▶  sponsor-signed: Open → Cancelled,
                                      funds back to sponsor, link is dead
 7b. After expiry, by anyone:
     refund / refund_batch  ───────▶  Open + expired → Refunded,
                                      funds back to sponsor only
```

**Fees:** every sender and recipient transaction goes through Smart Account Kit's relayer, so nobody needs XLM for gas.

**Where data lives:**

| Data | Where |
|---|---|
| Money, amounts, expiry, public claim keys, status | Soroban contract (on-chain) |
| Secret claim keys | Only inside the link or QR (URL fragment) |
| Recipient names/labels, links, generated PINs | Only the sender's browser (`localStorage`) and CSV exports |
| Server database | None |

## QR codes, PINs and who can claim

**A QR code is the claim link in scannable form.** Scanning it on a phone opens the claim page, the same as tapping the link. Single vouchers show the QR right away; in a batch, every row has a **QR** button. Print them on cards, put them on a slide, or show them on your phone.

**Who can claim depends on the protection the sender chose:**

| Protection | What the link or QR holds | Who can claim | Best for |
|---|---|---|---|
| **No PIN** | The secret key | **Whoever opens it first**, like cash | Sending privately to one trusted person |
| **Shared PIN** (batch) | The key, encrypted with one PIN | Someone with the link **and** the PIN | Events: hand out QR cards, announce the PIN on stage |
| **Unique PIN** (batch, recommended) or **PIN** (single) | The key, encrypted with that person's PIN | Only someone with **both** that link and that PIN | Payouts: links by email, PINs by SMS |

How PIN sealing works: the browser stretches the PIN with PBKDF2-SHA-256 (600,000 rounds) into an AES-256-GCM key and encrypts the voucher's secret key with it. The encrypted blob goes into the link. The PIN itself is never stored on-chain, sent to a server, or written into the links CSV.

**And if a link leaks anyway:** the sender presses **Cancel**. The contract returns the money and the link stops working, whether or not it had a PIN.

## Security model

| Threat | What stops it |
|---|---|
| Someone copies a claim transaction and swaps in their own address | The signature covers the recipient address; the contract rejects it (`claim_signature_cannot_be_replayed_to_a_different_recipient`) |
| The same voucher is claimed twice, or claimed after a refund or cancel | Status checks on every action (`claim_pays_only_the_signed_recipient_once`, `sponsor_can_cancel_an_open_voucher_before_expiry`) |
| A key from one voucher is used to claim another in the same batch | Each voucher has its own key (`batch_locks_total_once_and_each_voucher_claims_independently`) |
| Someone other than the sender cancels | `cancel` requires the sponsor's signature; `cancel_batch` only touches the caller's own vouchers (`cancel_requires_the_sponsor_signature`, `cancel_batch_skips_claimed_and_other_sponsors_vouchers`) |
| Refunds sent to an attacker | Refunds and cancels can only pay the original sponsor |
| A half-created batch locks funds behind missing links | `create_batch` is all or nothing (`batch_is_all_or_nothing`); the UI seals every link before funding and saves after each chunk |
| A link leaks (screenshot, wrong chat) | PIN sealing makes the link useless alone; **cancel** recovers the money either way |
| Secrets reaching a server | The key lives in the URL fragment, which browsers never send in requests; there is no backend |

**Honest limits:** a PIN is checked in the browser, so someone holding a sealed link can guess PINs offline. 600,000 rounds per guess slows this down. 12-digit PINs (the batch default) are far stronger than 8-digit ones, but a PIN is a second factor, not a vault, and cancel is the real backstop. A voucher with no PIN is a bearer instrument until it's claimed or cancelled.

## How to run

**Requirements:** Node.js 22+ and internet access to Stellar testnet. Rust and the Stellar CLI are only needed to *rebuild* the contract.

```sh
npm install
npm run dev        # deploys the contract if needed, then serves http://localhost:5173
```

On first run, `npm run dev` creates a local testnet deployer key in `.orbit-voucher-testnet.json` (mode `0600`, gitignored), funds it with Friendbot, deploys the checked-in WASM, and writes `.env.local`. It redeploys automatically when the WASM changes. **No environment variables or secrets need to be set by hand.** `.env.example` shows what setup writes.

Open the app on **`localhost`** (passkeys need `localhost` or HTTPS) in Chrome, Safari or Edge.

**Without a browser:**

```sh
npm test           # 13 JS unit tests + 20 contract tests
npm run smoke      # live testnet: batch of 4 → claim 1 → cancel 1 (and prove its link fails) → wait for expiry → sweep-refund 2
```

`npm run smoke` takes about 2 minutes and prints every explorer link. It signs with the deployer key instead of a passkey, so it checks the contract end to end without WebAuthn.

## Judge walkthrough (about 5 minutes)

Use two browser windows: your normal one (sender) and a private window or another profile (recipient).

1. **Fund a batch.** Open `http://localhost:5173/#batch` and click **Create passkey wallet**. Keep the 3 sample rows, set **Claim window** to *1 minute (demo)* and **Claim protection** to *A unique 12-digit PIN per person*. Click **Lock funds & create links**: one passkey approval, one transaction.
2. **Claim with a PIN.** Click **PINs CSV** and **Copy** on Ada's row. Paste the link into the recipient window: it shows the amount *before* any wallet exists. Create a passkey wallet, type Ada's PIN from the CSV, and claim.
3. **Cancel a "leaked" link.** In the sender window, click **Cancel** on Grace's row. Open Grace's link in the recipient window: *Cancelled by the sender*.
4. **Track it.** Click **Refresh status**: Ada is *Claimed* and Grace is *Cancelled*. After a minute, Linus shows *Expired*.
5. **Take back the rest.** Click **Take back 1 unclaimed**, then **Refresh**. Every action links to its transaction on stellar.expert.

The **Single voucher** tab does the same for one payment: a QR code, an optional PIN, and **Take back now**. For USDC, first send testnet USDC to the passkey wallet from the [Circle faucet](https://faucet.circle.com/).

## Verify on testnet

Contract: [`CDVYL6GU373UAB55O2JBHZA2U3NJLNGGGHFYVPNHCK7OWV4MTGVBMWQ4`](https://stellar.expert/explorer/testnet/contract/CDVYL6GU373UAB55O2JBHZA2U3NJLNGGGHFYVPNHCK7OWV4MTGVBMWQ4)

| Step | Transaction |
|---|---|
| WASM upload | [`21a289f4…`](https://stellar.expert/explorer/testnet/tx/21a289f4291ebda1b6086ba15ab8ae93dd953534247d59df38fe6cee750642f1) |
| Contract deploy | [`0653ae10…`](https://stellar.expert/explorer/testnet/tx/0653ae10cbdfa215a282d81687c595ee84bb14b1f80d6b7633d7d3ba7f985493) |
| `create_batch`: 4 vouchers, 5 XLM, one transfer | [`52ddb1c2…`](https://stellar.expert/explorer/testnet/tx/52ddb1c2574299ec7820df5519ecc8b959535cc0cc5bde22a60c78380c0a1386) |
| `claim`: voucher 1 paid to a new account | [`589d9e84…`](https://stellar.expert/explorer/testnet/tx/589d9e84e2a0ba7eade8640e56b8e8e22c697b264bbef66b4d2b7b1b4071a1d2) |
| `cancel_batch`: voucher 2 taken back before expiry | [`ffbb2a9f…`](https://stellar.expert/explorer/testnet/tx/ffbb2a9ff790b9673ed9d18bad77cf5f538c18025246bc600244253eb7bbb65e) |
| `refund_batch`: vouchers 3 and 4 returned; claimed and cancelled skipped | [`30c44e1a…`](https://stellar.expert/explorer/testnet/tx/30c44e1ac77d79e65c93d9bd328e9a3ca7dcd358be95a42de1a38697251fe696) |

A fresh checkout deploys its own copy of the contract, so your IDs will differ. Setup prints them.

## Contract API

Source: [`contracts/orbit-voucher/src/lib.rs`](contracts/orbit-voucher/src/lib.rs)

| Function | Auth | What it does |
|---|---|---|
| `create(id, sponsor, token, amount, expires_at, claim_key)` | sponsor | Lock one voucher |
| `create_batch(sponsor, token, expires_at, entries)` | sponsor | Lock up to 20 vouchers with one transfer; all or nothing; returns the total |
| `claim(id, recipient, signature)` | voucher key signature | Pay an open, unexpired voucher to the signed recipient |
| `cancel(id)` | sponsor | Take back an open voucher at any time |
| `cancel_batch(sponsor, ids)` | sponsor | Cancel up to 20; skips claimed, closed, missing or other sponsors' vouchers |
| `refund(id)` / `refund_batch(ids)` | anyone | Return open, expired vouchers to their sponsor; the batch call skips the rest |
| `get_voucher(id)` / `get_vouchers(ids)` | — | Read voucher data and status |
| `claim_message(id, recipient)` | — | The exact bytes to sign: `"ORBIT_VOUCHER_CLAIM_V1" ‖ id (u64 BE) ‖ recipient ScVal XDR` |

**Status:** `Open = 0`, `Claimed = 1`, `Refunded = 2`, `Cancelled = 3`.

**Events** (with `id` and the account as topics, for indexers): `voucher_created`, `voucher_claimed`, `voucher_cancelled`, `voucher_refunded`.

**Errors:** `InvalidAmount`, `InvalidExpiry`, `MissingVoucher`, `AlreadyClaimed`, `Expired`, `NotExpired`, `VoucherExists`, `AlreadyRefunded`, `EmptyBatch`, `BatchTooLarge`, `AmountOverflow`, `Cancelled`.

A full 20-voucher `create_batch` has been simulated on testnet within resource limits (resource fee ≈ 0.094 XLM, paid by the relayer).

## Architecture and code layout

```
contracts/orbit-voucher/
  src/lib.rs            Soroban contract
  src/test.rs           20 contract tests
  wasm/                 Checked-in WASM that `npm run dev` deploys
src/
  lib/                  Pure logic shared by browser and Node (unit-tested)
    amounts.js          Exact decimal ↔ token-unit conversion, expiry
    claim.js            Claim message, signing, PIN sealing, PIN generation, links
    batch.js            Row parsing, chunking, status mapping, CSV exports
    voucher-client.js   Contract call arguments and wallet-free reads
  wallet.js             Passkey wallet (Smart Account Kit) and sponsored contract calls
  main.js               Single voucher and claim screens
  batch-ui.js           Batch payout and dashboard
  ui.js, config.js      Shared UI helpers and testnet configuration
scripts/
  ensure-testnet.mjs    Deploy or redeploy and write .env.local
  smoke-testnet.mjs     Live end-to-end contract run
tests/                  JS unit tests (node --test)
```

**Stack:** Soroban (soroban-sdk 26), Stellar JS SDK 16, Smart Account Kit 0.8 (passkey smart accounts and relayer), Vite, and plain JavaScript with no UI framework.

## Tests

```sh
npm test             # everything below
npm run test:js      # 13 tests: amounts, 1-minute expiry regression, CSV parsing/escaping, PIN generation,
                     # PIN seal/unseal, claim-message vectors, signature binding, status mapping
npm run test:contract  # 20 tests: claims, replay to another recipient, expiry, refunds, batches (all-or-nothing,
                       # duplicates, limits), cancel (auth, after claim, batch skipping), events, shared vectors
npm run smoke        # live testnet lifecycle (see above)
```

The claim message is pinned by **shared test vectors**: the same hex appears in `src/test.rs` and `tests/claim.test.mjs`, for both `G…` account and `C…` contract recipients. That proves the browser signs exactly what the contract verifies.

## What's finished and what isn't

**Done and running on testnet:** single and batch vouchers (XLM and testnet USDC), passkey wallet creation and claim, sponsored fees, wallet-free voucher preview, PIN sealing (single, shared and unique per person), cancel and batch cancel, refund and batch refund, live status dashboard, QR per voucher, links and PINs CSV exports, and contract events.

**Not done, stated plainly:**

- **Testnet only and not audited.** It relies on the experimental Smart Account Kit and a shared public relayer.
- **Batch runs are stored only in the sender's browser.** Labels, links and generated PINs live in `localStorage`. Clearing site data loses them, though not the funds: the CSV exports are the backup, and cancel or refund need only the voucher IDs. There's no cloud sync.
- **PINs are checked in the browser**, so they can be guessed offline from a sealed link (see [Security model](#security-model)). Cancel is the backstop.
- **Recipients claim into a new passkey wallet.** Claiming to an existing wallet, and cash-out, are on the roadmap.
- **Shared testnet services** (Friendbot, RPC, relayer) can rate-limit. If something fails, retry or rerun `npm run dev`; setup reuses its state.
- **No hosted demo yet;** run it locally as above.

## Roadmap

These are **not built yet**. They're where the project goes next.

- **Cash out through Stellar anchors (SEP-24):** let a recipient turn a claimed USDC voucher into local currency or mobile money, so the person who has never used crypto ends with cash in hand.
- **Claim to any wallet:** pay into an existing Stellar account or wallet (such as Varial or MetaMask on Stellar) instead of a new passkey account.
- **Agent and API payouts (x402):** an endpoint where a bot or AI agent pays bounties or rewards by minting vouchers, with the same cancel and refund guarantees.
- **Cross-chain claims (Circle CCTP):** claim USDC on Stellar, or move it to another chain in the same flow.
- **Encrypted run sync:** back up batch runs across devices, encrypted with the sender's passkey, so nothing lives only in one browser.
- **Notifications:** email or SMS delivery of links and PINs directly from the dashboard, kept on separate channels.
- **Keeper for automatic refunds:** since `refund_batch` is permissionless, a small bot can sweep every expired voucher back to its sponsor.
- **Team treasuries:** fund payout runs from a multisig or organization smart account with spending policies.
- **Mainnet launch** after an independent security review.

## Development

```sh
npm run build:contract   # needs Stellar CLI + `rustup target add wasm32v1-none`; copies WASM into contracts/…/wasm
npm run setup            # redeploys if the WASM changed
npm test
npm run build            # production frontend in dist/
```

See [AGENTS.md](AGENTS.md) for contributor and automation notes.

## License

MIT
