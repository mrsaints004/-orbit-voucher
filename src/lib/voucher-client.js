import {
  Account, Address, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { MAX_BATCH } from './batch.js';

const u64 = (value) => nativeToScVal(BigInt(value), { type: 'u64' });
const i128 = (value) => nativeToScVal(BigInt(value), { type: 'i128' });
const bytes = (value) => xdr.ScVal.scvBytes(Buffer.from(value));
const address = (value) => Address.fromString(String(value)).toScVal();

/** Contract call arguments, in the order the contract declares them. */
export const args = {
  create: ({ id, sponsor, token, units, expiresAt, claimKey }) => [
    u64(id), address(sponsor), address(token), i128(units), u64(expiresAt), bytes(claimKey),
  ],
  createBatch: ({ sponsor, token, expiresAt, entries }) => [
    address(sponsor), address(token), u64(expiresAt),
    xdr.ScVal.scvVec(entries.map((entry) => xdr.ScVal.scvMap([
      // contracttype structs are maps with keys in alphabetical order.
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: i128(entry.units) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('claim_key'), val: bytes(entry.claimKey) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('id'), val: u64(entry.id) }),
    ]))),
  ],
  claim: ({ id, recipient, signature }) => [u64(id), address(recipient), bytes(signature)],
  refund: ({ id }) => [u64(id)],
  refundBatch: ({ ids }) => [xdr.ScVal.scvVec(ids.map(u64))],
  cancel: ({ id }) => [u64(id)],
  cancelBatch: ({ sponsor, ids }) => [address(sponsor), xdr.ScVal.scvVec(ids.map(u64))],
};

/**
 * Read-only contract access. Reads are simulations from a throwaway source
 * account, so a recipient can see a voucher before creating any wallet.
 */
export class VoucherReader {
  constructor({ rpcUrl, networkPassphrase, contractId }) {
    this.server = new rpc.Server(rpcUrl);
    this.networkPassphrase = networkPassphrase;
    this.contractId = contractId;
  }

  async simulate(method, callArgs) {
    if (!this.contractId) throw new Error('Voucher contract is not configured. Restart the demo setup.');
    const source = new Account(Keypair.random().publicKey(), '0');
    const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: this.networkPassphrase })
      .addOperation(new Contract(this.contractId).call(method, ...callArgs))
      .setTimeout(30).build();
    const response = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(response) || !response.result?.retval) {
      const missing = /Error\(Contract, #3\)/.test(response.error || '');
      throw new Error(missing ? 'No voucher with this ID exists on Stellar.' : 'Could not read from Stellar. Check your connection and retry.');
    }
    return scValToNative(response.result.retval);
  }

  getVoucher(id) {
    if (!/^\d{1,20}$/.test(String(id))) throw new Error('Voucher ID is malformed. Open the complete claim link or ask the sender to resend it.');
    return this.simulate('get_voucher', [u64(id)]);
  }

  /** Reads any number of vouchers, MAX_BATCH per simulation. Missing ids give null. */
  async getVouchers(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += MAX_BATCH) {
      const part = ids.slice(i, i + MAX_BATCH);
      out.push(...await this.simulate('get_vouchers', [xdr.ScVal.scvVec(part.map(u64))]));
    }
    return out;
  }

  async nowSeconds() {
    const ledger = await this.server.getLatestLedger();
    return Number(ledger.closeTime || Math.floor(Date.now() / 1000));
  }
}
