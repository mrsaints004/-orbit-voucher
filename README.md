# Orbit Voucher

**Pay people who don't have a Stellar wallet yet: send one link, and they claim with a passkey.** Orbit Voucher locks XLM or USDC in a Soroban contract and gives you claim links. Recipients open a link, create a passkey smart account in the browser (no extension, no seed phrase, no fees) and claim. Unclaimed money goes back to the sender after expiry.

**Who it's for:** community managers, DAOs, hackathon and bounty organizers, and event hosts who need to pay many people at once, many of whom have never used a Stellar wallet. Today they either collect wallet addresses one by one or give up on paying on-chain.

Two modes:

- **Single voucher:** one link or QR code, with an optional PIN, for a gift or a first payment.
- **Batch payout:** paste `label, amount` rows (up to 100) and get one claim link per person. A dashboard reads live status from the contract (open, claimed, refundable, refunded) and lets you **sweep back everything unclaimed in one transaction** once the claim window closes. Exports CSV for mail merge.

Built with the 2026 Stellar stack: **Smart Account Kit** passkey wallets, the public **smart-account relayer** for sponsored fees, Soroban **`#[contractevent]`** events, and Ed25519 verification on-chain.

## How to run

Requirements: **Node.js 22+** and internet access to Stellar testnet. Rust and the Stellar CLI are needed only to rebuild the contract.

```sh
npm install
npm run dev        # deploys the contract if needed, then serves http://localhost:5173
```

On first run, `npm run dev` creates a local testnet deployer key in `.orbit-voucher-testnet.json` (mode `0600`, gitignored), funds it with Friendbot, deploys the checked-in WASM, and writes `.env.local`. It redeploys automatically when the WASM changes. No environment variables or secrets need to be set by hand. `.env.example` lists the values the setup writes.

Open the app on **`localhost`** (passkeys need `localhost` or HTTPS) in Chrome, Safari or Edge.

### Check it without a browser

```sh
npm test           # 12 JS unit tests + 16 contract tests
npm run smoke      # live testnet run: create a 3-voucher batch, claim one, wait for expiry, sweep-refund the rest
```

`npm run smoke` takes about 90 seconds and prints each transaction's explorer link. It uses the deployer key, not a passkey, so it checks the contract end to end without WebAuthn.

### Judge walkthrough (about 5 minutes)

1. **Batch:** open `http://localhost:5173/#batch` and create a passkey wallet. It's funded automatically with testnet XLM, and fees are sponsored. Keep the sample rows, pick **1 minute (demo)**, and click **Lock funds & create links**: one passkey approval, one transaction.
2. **Claim:** copy one row's link into a private window or another browser profile. The page shows the amount and status **before** any wallet exists. Create a passkey wallet and claim.
3. **Track:** back in the sender window, click **Refresh status**: that row is now *Claimed*.
4. **Sweep:** after the minute, refresh again. The other rows show *Expired · refundable*. Click **Refund 2 expired**: one transaction returns both. Refresh to see *Refunded*.
5. Reopen the claimed link: it says *Already claimed*. Every action links to its transaction on stellar.expert.

The **Single voucher** tab does the same for one payment, with an optional PIN. For USDC, first send testnet USDC to the passkey wallet from the [Circle faucet](https://faucet.circle.com/).

## Verify on testnet

Contract: [`CBL4ZOQ2KNU4BSSAG7CMBNLYELXRSSJAJBGGRBBZYV2JO4LARGBZOSCO`](https://stellar.expert/explorer/testnet/contract/CBL4ZOQ2KNU4BSSAG7CMBNLYELXRSSJAJBGGRBBZYV2JO4LARGBZOSCO)

| Step | Transaction |
|---|---|
| WASM upload | [`7c755162…`](https://stellar.expert/explorer/testnet/tx/7c75516268e5a6cdd55f2e1e3b2ddd0549520c77fa4253ebc44fec6c0a7086cf) |
| Contract deploy | [`5c85c81b…`](https://stellar.expert/explorer/testnet/tx/5c85c81b6418506c331376f62082e76c76a9dd723fd88a7f49530ec3a2309d12) |
| `create_batch`: 3 vouchers, one transfer | [`27d322b6…`](https://stellar.expert/explorer/testnet/tx/27d322b6a4688c9284ff905026a2c9373e9380f20d0c9a0606cf809c6f182fa2) |
| `claim`: voucher 1 paid to a new account | [`a8b8352e…`](https://stellar.expert/explorer/testnet/tx/a8b8352e041b0d41b40d53252d43301625f6365e71cdee28a607798082622729) |
| `refund_batch`: 2 refunded, claimed one skipped | [`468c7b84…`](https://stellar.expert/explorer/testnet/tx/468c7b84ce0c69ea33642236638eab0fa0634dc9e8594534dfbe2e4b0a543243) |

A fresh checkout deploys its own copy of the contract, so your IDs will differ. The setup prints them.

## How it works

```
Sender (passkey wallet)                Soroban contract                     Recipient
─────────────────────                  ────────────────                     ─────────
1. Browser makes a one-time
   Ed25519 key per voucher
2. create / create_batch ───────────▶  stores {sponsor, token, amount,
   (public keys + amounts)             expiry, claim_key, status=Open},
                                       pulls the total in one transfer,
                                       emits voucher_created
3. Link = /#claim?id=…&key=<secret>  ─────── shared privately ─────────▶  4. Page reads the voucher (no wallet needed)
                                                                           5. Creates a passkey smart account
                                                                           6. Signs "ORBIT_VOUCHER_CLAIM_V1‖id‖recipient"
                                                                              with the one-time key
                                       ◀──────────────── claim(id, recipient, sig)
                                       verifies the signature, sets
                                       status=Claimed, pays recipient,
                                       emits voucher_claimed
7. After expiry: refund / refund_batch ▶ pays Open + expired vouchers back
                                       to the sponsor, skips the rest,
                                       emits voucher_refunded
```

- **The secret never reaches a server.** It lives in the URL fragment (`#…`), which browsers don't send in requests. Only the public key goes on-chain.
- **A signature can't be redirected.** It covers the voucher ID *and* the recipient address, so someone who copies a pending claim can't swap in their own address. A test checks that the browser and contract build identical bytes for both account (`G…`) and contract (`C…`) addresses.
- **No wallet, no fees, no extension.** The passkey is the wallet (Smart Account Kit), and the relayer pays transaction fees.
- **Refunds are permissionless but safe.** Anyone can call `refund_batch`, but money can only go back to the original sponsor.

### Contract API (`contracts/orbit-voucher/src/lib.rs`)

| Function | Purpose |
|---|---|
| `create(id, sponsor, token, amount, expires_at, claim_key)` | Lock one voucher |
| `create_batch(sponsor, token, expires_at, entries)` | Lock up to 20 vouchers with one transfer; all or nothing |
| `claim(id, recipient, signature)` | Pay an open voucher to the signed recipient |
| `refund(id)` / `refund_batch(ids)` | Return expired open vouchers to the sponsor; the batch call skips ineligible IDs |
| `get_voucher(id)` / `get_vouchers(ids)` | Read status (`Open`, `Claimed`, `Refunded`) |
| `claim_message(id, recipient)` | The exact bytes to sign |

Events: `voucher_created`, `voucher_claimed` and `voucher_refunded`, with `id` and the account as topics, for indexers.

### Code layout

```
contracts/orbit-voucher/   Soroban contract, tests, checked-in WASM
src/lib/                   Pure logic shared by browser and Node: amounts, claim signing, batch parsing, contract client
src/wallet.js              Passkey wallet (Smart Account Kit) and sponsored contract calls
src/main.js, batch-ui.js   Single voucher, batch dashboard, and claim screens
scripts/                   Testnet setup and smoke test
tests/                     JS unit tests (node --test)
```

## What's finished and what isn't

**Working on testnet:** single and batch vouchers for XLM and testnet USDC, passkey wallet creation and claim, sponsored fees, PIN-sealed links, live status dashboard, batch sweep refund, CSV export, and contract events.

**Limits, stated plainly:**

- **Testnet only, not audited.** It combines the experimental Smart Account Kit and a shared public relayer. Don't use real funds.
- **Batch runs (labels and links) are stored only in the sender's browser `localStorage`.** Clearing site data loses the links, though not the funds: after expiry the sweep needs only IDs, and the CSV export is the backup. There is no server or account sync.
- **Batch links are bearer links:** whoever opens one first can claim it. PIN protection is available for single vouchers only. A PIN stops casual use of a leaked link but can be brute-forced offline from the link, so use 12 digits and send the PIN separately.
- **Recipients claim into a new passkey wallet.** There's no cash-out or off-ramp flow yet.
- Friendbot, the testnet RPC and the relayer are shared services and may rate-limit. If setup or a passkey request fails, rerun `npm run dev` or retry. The setup reuses its state.

## Development

```sh
npm run build:contract   # needs Stellar CLI + rustup target add wasm32v1-none; copies WASM into contracts/…/wasm
npm run setup            # redeploys if the WASM changed
npm test
npm run build            # production frontend in dist/
```

## License

MIT
