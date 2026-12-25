# AGENTS.md

Orbit Voucher: Soroban escrow vouchers claimed with passkey smart accounts. Read README.md first.

## Run

- `npm install`, then `npm run dev`. This deploys the contract to testnet if needed and serves on http://localhost:5173.
- No secrets to set. Setup writes `.env.local` and `.orbit-voucher-testnet.json` (deployer key). Both are gitignored: never commit or print them.

## Verify

- `npm test`: JS unit tests (`tests/`) and contract tests (`cargo test -p orbit-voucher`).
- `npm run smoke`: live testnet batch create → claim → cancel_batch → refund_batch, with no browser.
- Passkey flows (wallet creation, claim in the UI) need a real browser with WebAuthn and can't be run headless.

## Change the contract

1. Edit `contracts/orbit-voucher/src/lib.rs` and add tests in `src/test.rs`.
2. `npm run build:contract` rebuilds the WASM and copies it to `contracts/orbit-voucher/wasm/`. Commit the WASM.
3. `npm run setup` notices the new WASM hash and redeploys.
4. If you change `claim_message`, update the shared vectors in both `src/test.rs` and `tests/claim.test.mjs`.
5. `MAX_BATCH` is 20 in both `lib.rs` and `src/lib/batch.js`; keep them equal.
6. Voucher status numbers (`Open = 0`, `Claimed = 1`, `Refunded = 2`, `Cancelled = 3`) are mirrored in `voucherState` in `src/lib/batch.js`.

## Security rules

- PINs must never be written to the links CSV or sent anywhere. Only generated per-person PINs are kept (in `localStorage`) so the sender can export them separately.
- Claim secrets stay in the URL fragment. Never move them into query strings or logs.
