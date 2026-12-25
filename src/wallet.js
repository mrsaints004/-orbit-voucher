import { IndexedDBStorage, SmartAccountKit } from 'smart-account-kit';
import { config } from './config.js';

const kit = new SmartAccountKit({
  rpcUrl: config.rpcUrl,
  networkPassphrase: config.networkPassphrase,
  accountWasmHash: config.accountWasmHash,
  acceptedWasmHashes: [config.accountWasmHash],
  acceptedBirthWasmHashes: [config.accountWasmHash],
  webauthnVerifierAddress: config.webauthnVerifier,
  relayerUrl: config.relayerUrl,
  storage: new IndexedDBStorage(),
  rpName: 'Orbit Voucher',
});

/** The connected passkey smart account, shared by every screen. */
export const wallet = { address: '' };

const listeners = new Set();
export const onWalletChange = (listener) => listeners.add(listener);
const changed = () => listeners.forEach((listener) => listener(wallet.address));

/** Restores a passkey wallet from a previous visit without prompting. */
export async function restoreWallet() {
  try {
    const connected = await kit.connectWallet();
    if (connected && kit.contractId) { wallet.address = kit.contractId; changed(); }
  } catch {}
  return wallet.address;
}

export async function connectWallet() {
  await kit.connectWallet({ prompt: true });
  if (!kit.contractId) throw new Error('No passkey wallet was connected.');
  wallet.address = kit.contractId;
  changed();
  return wallet.address;
}

export async function createWallet(role) {
  const result = await kit.createWallet('Orbit Voucher', role + '-' + Math.random().toString(36).slice(2, 8), {
    autoSubmit: true,
    autoFund: true,
    nativeTokenContract: config.nativeToken,
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required' },
  });
  if (!result.contractId || (result.submitResult && !result.submitResult.success)) {
    throw new Error(result.submitResult?.error?.message || 'Passkey wallet deployment did not complete.');
  }
  wallet.address = result.contractId;
  changed();
  return wallet.address;
}

/**
 * Calls the voucher contract from the passkey wallet. The passkey signs; the
 * relayer pays the fee. Returns the submit result, including `hash`.
 */
export async function invoke(method, callArgs, action) {
  if (!config.contractId) throw new Error('Testnet setup is incomplete. Stop and rerun npm run dev.');
  if (!wallet.address) throw new Error('Create or connect your passkey wallet first.');
  const result = await kit.executeAndSubmit(config.contractId, method, callArgs);
  if (!result?.success) throw new Error(result?.error?.message || action + ' failed. Check the transaction and try again.');
  return result;
}
