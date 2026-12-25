import { Address } from '@stellar/stellar-sdk';

const DOMAIN = new TextEncoder().encode('ORBIT_VOUCHER_CLAIM_V1');

/**
 * The bytes a voucher key signs to claim to `recipient`. Must match the
 * contract's `claim_message`: domain || id as big-endian u64 || recipient
 * ScVal XDR.
 */
export function claimMessage(id, recipient) {
  const idBytes = new Uint8Array(8);
  new DataView(idBytes.buffer).setBigUint64(0, BigInt(id), false);
  const recipientXdr = Address.fromString(String(recipient)).toScVal().toXDR();
  const message = new Uint8Array(DOMAIN.length + 8 + recipientXdr.length);
  message.set(DOMAIN, 0);
  message.set(idBytes, DOMAIN.length);
  message.set(recipientXdr, DOMAIN.length + 8);
  return message;
}

/** Signs the claim message with the voucher's one-time Keypair. */
export function signClaim(voucherKeypair, id, recipient) {
  return voucherKeypair.sign(Buffer.from(claimMessage(id, recipient)));
}

/** A random 48-bit voucher id as a decimal string (fits u64, safe in URLs). */
export function randomVoucherId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n).toString();
}

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

/** PIN rules shared by single and batch vouchers. */
export const PIN_PATTERN = /^\d{8,12}$/;

/** A uniformly random numeric PIN (default 12 digits), by rejection sampling. */
export function randomPin(length = 12) {
  let pin = '';
  while (pin.length < length) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < 250) pin += String(byte % 10);
  }
  return pin;
}

const PBKDF2_ITERATIONS = 600000;

async function pinKey(pin, salt, usage) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
}

/** Encrypts the claim secret with a PIN: "salt.iv.ciphertext", base64url. */
export async function encryptVoucherKey(secret, pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await pinKey(pin, salt, 'encrypt');
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)));
  return [bytesToBase64Url(salt), bytesToBase64Url(iv), bytesToBase64Url(ciphertext)].join('.');
}

export async function decryptVoucherKey(sealed, pin) {
  const [saltPart, ivPart, cipherPart] = String(sealed).split('.');
  if (!saltPart || !ivPart || !cipherPart) throw new Error('The protected claim link is malformed.');
  const key = await pinKey(pin, base64UrlToBytes(saltPart), 'decrypt');
  try {
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlToBytes(ivPart) }, key, base64UrlToBytes(cipherPart));
    return new TextDecoder().decode(plaintext);
  } catch { throw new Error('That PIN did not unlock the voucher.'); }
}

/** Builds the claim link. The secret lives only in the URL fragment. */
export function claimUrl(origin, id, payload) {
  const [name, value] = payload.sealed ? ['sealed', payload.sealed] : ['key', payload.key];
  return origin + '/#claim?id=' + encodeURIComponent(id) + '&' + name + '=' + encodeURIComponent(value);
}
