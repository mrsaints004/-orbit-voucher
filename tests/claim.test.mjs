import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import {
  PIN_PATTERN, claimMessage, claimUrl, decryptVoucherKey, encryptVoucherKey, randomPin, randomVoucherId, signClaim,
} from '../src/lib/claim.js';

// Same vectors as claim_message_matches_the_javascript_client in the contract tests.
const VECTORS = [
  ['GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7', '4f524249545f564f55434845525f434c41494d5f5631000000000000002a000000120000000000000000019472628ee78eb92714d22d0390963c24d927ea009999486e891fac2daa9c21'],
  ['CBL4ZOQ2KNU4BSSAG7CMBNLYELXRSSJAJBGGRBBZYV2JO4LARGBZOSCO', '4f524249545f564f55434845525f434c41494d5f5631000000000000002a000000120000000157ccba1a5369c0ca4037c4c0b57822ef194920484c688439c574977160898397'],
];

test('claim message matches the contract byte for byte', () => {
  for (const [recipient, hex] of VECTORS) {
    assert.equal(Buffer.from(claimMessage(42n, recipient)).toString('hex'), hex);
  }
});

test('claim signature verifies only for the signed recipient', () => {
  const key = Keypair.random();
  const [a, b] = [VECTORS[0][0], VECTORS[1][0]];
  const signature = signClaim(key, '7', a);
  assert.equal(signature.length, 64);
  assert.ok(key.verify(Buffer.from(claimMessage(7n, a)), signature));
  assert.ok(!key.verify(Buffer.from(claimMessage(7n, b)), signature));
  assert.ok(!key.verify(Buffer.from(claimMessage(8n, a)), signature));
});

test('voucher ids are decimal and fit in 48 bits', () => {
  for (let i = 0; i < 200; i++) {
    const id = randomVoucherId();
    assert.match(id, /^\d+$/);
    assert.ok(BigInt(id) < 2n ** 48n);
  }
});

test('PIN sealing round-trips and rejects a wrong PIN', async () => {
  const secret = Keypair.random().secret();
  const sealed = await encryptVoucherKey(secret, '12345678');
  assert.equal(sealed.split('.').length, 3);
  assert.equal(await decryptVoucherKey(sealed, '12345678'), secret);
  await assert.rejects(decryptVoucherKey(sealed, '87654321'), /did not unlock/);
});

test('claim URL keeps the secret in the fragment', () => {
  const url = claimUrl('https://example.test', '99', { key: 'SABC' });
  assert.equal(url, 'https://example.test/#claim?id=99&key=SABC');
  assert.ok(claimUrl('https://example.test', '99', { sealed: 'a.b.c' }).endsWith('&sealed=a.b.c'));
});

test('generated PINs are 12 random digits and pass the PIN rule', () => {
  const pins = new Set();
  for (let i = 0; i < 300; i++) {
    const pin = randomPin();
    assert.match(pin, /^\d{12}$/);
    assert.ok(PIN_PATTERN.test(pin));
    pins.add(pin);
  }
  assert.equal(pins.size, 300);
  assert.ok(!PIN_PATTERN.test('1234567'));
  assert.ok(!PIN_PATTERN.test('1234567890123'));
});
