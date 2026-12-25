import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const root = process.cwd();
const stateFile = resolve(root, '.orbit-voucher-testnet.json');
const envFile = resolve(root, '.env.local');
const wasmFile = resolve(root, 'contracts/orbit-voucher/wasm/orbit_voucher.wasm');
const rpcUrl = 'https://soroban-testnet.stellar.org';
const network = Networks.TESTNET;
const server = new rpc.Server(rpcUrl);
const wasm = readFileSync(wasmFile);
const localWasmHash = createHash('sha256').update(wasm).digest('hex');

async function loadState() {
  if (!existsSync(stateFile)) return null;
  try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return null; }
}

async function ensureFundedAccount(keypair) {
  try { await server.getAccount(keypair.publicKey()); return; } catch {}
  const response = await fetch('https://friendbot.stellar.org/?addr=' + encodeURIComponent(keypair.publicKey()));
  if (!response.ok) throw new Error('Friendbot could not fund the local testnet deployer. Try npm run dev again.');
  for (let attempt = 0; attempt < 20; attempt++) {
    try { await server.getAccount(keypair.publicKey()); return; } catch {}
    await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
  }
  throw new Error('Testnet deployer was funded but did not appear on Soroban RPC yet.');
}

async function submit(operation, keypair) {
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, { fee: '100000', networkPassphrase: network })
    .addOperation(operation).setTimeout(180).build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) throw new Error(simulation.error || 'Testnet simulation failed.');
  const prepared = rpc.assembleTransaction(tx, simulation).build();
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new Error('Testnet rejected contract setup transaction.');
  for (let i = 0; i < 90; i++) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'SUCCESS') return { ...result, hash: sent.hash };
    if (result.status === 'FAILED') throw new Error('Contract setup failed on testnet. Check the Soroban SDK version and RPC.');
  }
  throw new Error('Timed out waiting for testnet transaction ' + sent.hash);
}

async function contractIsLive(contractId) {
  if (!contractId) return false;
  try { await server.getContractWasmByContractId(contractId); return true; } catch { return false; }
}

let state = await loadState();
let keypair = state?.deployerSecret ? Keypair.fromSecret(state.deployerSecret) : Keypair.random();
await ensureFundedAccount(keypair);

const wasmChanged = state?.wasmHash && state.wasmHash !== localWasmHash;
if (wasmChanged || !(await contractIsLive(state?.contractId))) {
  console.log(wasmChanged
    ? 'Orbit Voucher: contract WASM changed, deploying a new contract on Stellar testnet…'
    : 'Orbit Voucher: installing the Soroban contract on Stellar testnet…');
  const upload = await submit(Operation.uploadContractWasm({ wasm }), keypair);
  const wasmHash = Buffer.from(scValToNative(upload.returnValue));
  const salt = randomBytes(32);
  const deployed = await submit(Operation.createCustomContract({
    address: Address.fromString(keypair.publicKey()),
    wasmHash,
    salt,
  }), keypair);
  const contractId = Address.fromScVal(deployed.returnValue).toString();
  state = {
    deployerSecret: keypair.secret(),
    contractId,
    wasmHash: wasmHash.toString('hex'),
    deploymentTransactions: { upload: upload.hash, deploy: deployed.hash },
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  console.log('Orbit Voucher testnet contract: ' + contractId);
  console.log('WASM upload: https://stellar.expert/explorer/testnet/tx/' + upload.hash);
  console.log('Contract deploy: https://stellar.expert/explorer/testnet/tx/' + deployed.hash);
} else {
  console.log('Orbit Voucher: using deployed testnet contract ' + state.contractId);
  console.log('Contract: https://stellar.expert/explorer/testnet/contract/' + state.contractId);
  if (state.deploymentTransactions) {
    console.log('WASM upload: https://stellar.expert/explorer/testnet/tx/' + state.deploymentTransactions.upload);
    console.log('Contract deploy: https://stellar.expert/explorer/testnet/tx/' + state.deploymentTransactions.deploy);
  }
}

const env = [
  'VITE_CONTRACT_ID=' + state.contractId,
  'VITE_RPC_URL=' + rpcUrl,
  'VITE_HORIZON_URL=https://horizon-testnet.stellar.org',
  'VITE_NETWORK_PASSPHRASE=Test SDF Network ; September 2015',
  'VITE_ACCOUNT_WASM_HASH=1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
  'VITE_WEBAUTHN_VERIFIER_ADDRESS=CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  'VITE_NATIVE_TOKEN_CONTRACT=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  'VITE_USDC_TOKEN_CONTRACT=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  'VITE_RELAYER_URL=https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev',
  '',
].join('\n');
writeFileSync(envFile, env);
