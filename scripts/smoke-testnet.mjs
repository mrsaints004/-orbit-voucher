// End-to-end check against the deployed testnet contract, with no browser:
// create a 4-voucher batch, claim one, cancel one early and show its link no
// longer pays, wait for expiry, then sweep-refund the rest.
// Uses the local deployer key from `npm run dev` as the sponsor.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  Contract, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative,
} from '@stellar/stellar-sdk';
import { args, VoucherReader } from '../src/lib/voucher-client.js';
import { randomVoucherId, signClaim } from '../src/lib/claim.js';
import { voucherState } from '../src/lib/batch.js';

const NATIVE = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const rpcUrl = 'https://soroban-testnet.stellar.org';
const stateFile = resolve(process.cwd(), '.orbit-voucher-testnet.json');
if (!existsSync(stateFile)) throw new Error('Run npm run dev (or node scripts/ensure-testnet.mjs) first to deploy the contract.');
const state = JSON.parse(readFileSync(stateFile, 'utf8'));
const server = new rpc.Server(rpcUrl);
const sponsor = Keypair.fromSecret(state.deployerSecret);
const reader = new VoucherReader({ rpcUrl, networkPassphrase: Networks.TESTNET, contractId: state.contractId });
const explorer = (hash) => 'https://stellar.expert/explorer/testnet/tx/' + hash;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function invoke(method, callArgs) {
  const account = await server.getAccount(sponsor.publicKey());
  const tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(state.contractId).call(method, ...callArgs)).setTimeout(120).build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(sponsor);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new Error(method + ' was rejected by testnet.');
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'SUCCESS') return { hash: sent.hash, value: result.returnValue ? scValToNative(result.returnValue) : undefined };
    if (result.status === 'FAILED') throw new Error(method + ' failed on testnet: ' + explorer(sent.hash));
  }
  throw new Error('Timed out waiting for ' + method);
}

// Creates the recipient from the sponsor's balance, so the test does not depend on Friendbot.
async function fundedRecipient() {
  const keypair = Keypair.random();
  const account = await server.getAccount(sponsor.publicKey());
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.createAccount({ destination: keypair.publicKey(), startingBalance: '2' }))
    .setTimeout(120).build();
  tx.sign(sponsor);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error('Could not create the test recipient account.');
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'SUCCESS') return keypair.publicKey();
    if (result.status === 'FAILED') throw new Error('Creating the test recipient failed: ' + explorer(sent.hash));
  }
  throw new Error('Timed out creating the test recipient.');
}

const EXPIRY_SECONDS = 110;
const vouchers = [5_000_000n, 10_000_000n, 15_000_000n, 20_000_000n].map((units) => ({ id: randomVoucherId(), units, key: Keypair.random() }));
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + EXPIRY_SECONDS);

console.log('Contract:', state.contractId);
const created = await invoke('create_batch', args.createBatch({
  sponsor: sponsor.publicKey(), token: NATIVE, expiresAt,
  entries: vouchers.map((v) => ({ id: v.id, units: v.units, claimKey: v.key.rawPublicKey() })),
}));
console.log('1. create_batch locked', Number(created.value) / 1e7, 'XLM in 4 vouchers:', explorer(created.hash));

const recipient = await fundedRecipient();
const first = vouchers[0];
const claimed = await invoke('claim', args.claim({ id: first.id, recipient, signature: signClaim(first.key, first.id, recipient) }));
console.log('2. claim paid voucher', first.id, 'to a fresh account:', explorer(claimed.hash));

const second = vouchers[1];
const cancelled = await invoke('cancel_batch', args.cancelBatch({ sponsor: sponsor.publicKey(), ids: [second.id] }));
console.log('3. cancel_batch took back voucher', second.id, 'before expiry:', explorer(cancelled.hash));
let cancelledClaimRejected = false;
try {
  await invoke('claim', args.claim({ id: second.id, recipient, signature: signClaim(second.key, second.id, recipient) }));
} catch { cancelledClaimRejected = true; }
if (!cancelledClaimRejected) throw new Error('A cancelled voucher was claimed.');
console.log('   ok: the cancelled link can no longer be claimed');

const wait = Number(expiresAt) - Math.floor(Date.now() / 1000) + 8;
console.log('   waiting', wait, 's for the remaining two to expire...');
await sleep(wait * 1000);

const refunded = await invoke('refund_batch', args.refundBatch({ ids: vouchers.map((v) => v.id) }));
console.log('4. refund_batch refunded', refunded.value, 'of 4 (claimed and cancelled are skipped):', explorer(refunded.hash));

const now = await reader.nowSeconds();
const states = (await reader.getVouchers(vouchers.map((v) => v.id))).map((v) => voucherState(v, now));
console.log('5. on-chain states:', states.join(', '));
if (states.join() !== 'claimed,cancelled,refunded,refunded' || refunded.value !== 2) throw new Error('Unexpected final state.');
console.log('Smoke test passed.');
