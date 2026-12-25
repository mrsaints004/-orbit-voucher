import test from 'node:test';
import assert from 'node:assert/strict';
import { amountFromUnits, expiryFromNow, parseTokenAmount } from '../src/lib/amounts.js';
import { MAX_BATCH, chunk, parsePayoutRows, payoutCsv, pinCsv, summarize, voucherState } from '../src/lib/batch.js';

test('parses and formats token amounts exactly', () => {
  assert.equal(parseTokenAmount('5', 7), 50_000_000n);
  assert.equal(parseTokenAmount('0.0000001', 7), 1n);
  assert.equal(parseTokenAmount(' 12.5 ', 6), 12_500_000n);
  assert.equal(amountFromUnits(12_500_000n, 6), '12.5');
  assert.equal(amountFromUnits(1n, 7), '0.0000001');
  assert.throws(() => parseTokenAmount('0', 7), /greater than zero/);
  assert.throws(() => parseTokenAmount('1.1234567', 6), /6 decimal/);
  assert.throws(() => parseTokenAmount('-1', 7), /positive amount/);
});

test('one-minute expiry is a whole number of seconds (regression)', () => {
  const now = 1_798_206_034_000;
  assert.equal(expiryFromNow('60', now), 1_798_206_094n);
  assert.equal(expiryFromNow(60.12, now), 1_798_206_094n);
  assert.throws(() => expiryFromNow(0, now), /future/);
});

test('payout rows accept labels with commas, headers and comments', () => {
  const { rows, errors } = parsePayoutRows('label, amount\n# ignored\nSmith, Jane, 25\n10\n\nBob,0.5', 7);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map((r) => [r.label, r.units]), [['Smith, Jane', 250_000_000n], ['Recipient 2', 100_000_000n], ['Bob', 5_000_000n]]);
});

test('payout rows report bad lines by number', () => {
  const { errors } = parsePayoutRows('Ada, 5\nGrace, abc\nLinus, 0', 7);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^Line 2:/);
  assert.match(errors[1], /^Line 3:/);
  assert.deepEqual(parsePayoutRows('', 7).errors, ['Add at least one payout row.']);
});

test('chunks follow the contract batch limit', () => {
  const parts = chunk(Array.from({ length: 45 }, (_, i) => i));
  assert.deepEqual(parts.map((p) => p.length), [MAX_BATCH, MAX_BATCH, 5]);
});

test('voucher state maps contract status and expiry', () => {
  assert.equal(voucherState(null, 0), 'missing');
  assert.equal(voucherState({ status: 0, expires_at: 100n }, 99), 'open');
  assert.equal(voucherState({ status: 0, expires_at: 100n }, 100), 'expired');
  assert.equal(voucherState({ status: 1, expires_at: 100n }, 500), 'claimed');
  assert.equal(voucherState({ status: 2, expires_at: 100n }, 500), 'refunded');
  assert.equal(voucherState({ status: 3, expires_at: 100n }, 50), 'cancelled');
  assert.deepEqual(summarize([{ status: 'open' }, { status: 'claimed' }, { status: 'claimed' }, { status: 'cancelled' }]),
    { open: 1, expired: 0, claimed: 2, refunded: 0, cancelled: 1, missing: 0, unknown: 0 });
});

test('links CSV escapes labels and never contains PINs', () => {
  const vouchers = [
    { label: 'Smith, "Jane"', amount: '25', id: '1', url: 'https://x/#claim?id=1&key=S' },
    { label: 'Bob', amount: '5', id: '2', url: 'https://x/#claim?id=2&sealed=a.b.c', sealed: true, pin: '123456789012' },
  ];
  const csv = payoutCsv(vouchers, 'XLM');
  assert.equal(csv.split('\n')[1], '"Smith, ""Jane""",25,XLM,1,open,no,https://x/#claim?id=1&key=S');
  assert.equal(csv.split('\n')[2], 'Bob,5,XLM,2,open,yes,https://x/#claim?id=2&sealed=a.b.c');
  assert.ok(!csv.includes('123456789012'));
  assert.equal(pinCsv(vouchers), 'label,voucher_id,pin\nBob,2,123456789012\n');
});
