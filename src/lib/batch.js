import { parseTokenAmount } from './amounts.js';

/** Must match MAX_BATCH in the contract. */
export const MAX_BATCH = 20;
/** Most rows one payout run accepts; larger runs are split into chunks of MAX_BATCH. */
export const MAX_ROWS = 100;

/**
 * Parses payout rows, one per line: "label, amount" or just "amount".
 * The amount is after the last comma, so labels may contain commas.
 * Blank lines, "#" comments and a "label,amount" header are skipped.
 */
export function parsePayoutRows(text, decimals) {
  const rows = [];
  const errors = [];
  String(text).split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    if (index === 0 && /^label\s*,\s*amount$/i.test(trimmed)) return;
    const cut = trimmed.lastIndexOf(',');
    const label = (cut === -1 ? '' : trimmed.slice(0, cut)).trim().replace(/^"|"$/g, '');
    const amountText = (cut === -1 ? trimmed : trimmed.slice(cut + 1)).trim();
    try {
      rows.push({ label: label || 'Recipient ' + (rows.length + 1), units: parseTokenAmount(amountText, decimals) });
    } catch (error) {
      errors.push('Line ' + (index + 1) + ': ' + error.message);
    }
  });
  if (!errors.length && !rows.length) errors.push('Add at least one payout row.');
  if (rows.length > MAX_ROWS) errors.push('A payout run holds up to ' + MAX_ROWS + ' rows; split the list.');
  return { rows, errors };
}

/** Splits items into arrays of at most `size`. */
export function chunk(items, size = MAX_BATCH) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const csvCell = (value) => /[",\n]/.test(String(value)) ? '"' + String(value).replace(/"/g, '""') + '"' : String(value);

/**
 * CSV of label, amount, asset, status and claim link, for mail merge or a
 * spreadsheet. PINs are never in this file: send them through another channel.
 */
export function payoutCsv(vouchers, asset) {
  const lines = [['label', 'amount', 'asset', 'voucher_id', 'status', 'pin_required', 'claim_link'].join(',')];
  for (const v of vouchers) {
    lines.push([v.label, v.amount, asset, v.id, v.status || 'open', v.sealed ? 'yes' : 'no', v.url].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

/** Separate CSV of label and PIN, for a second channel such as SMS. */
export function pinCsv(vouchers) {
  const lines = ['label,voucher_id,pin'];
  for (const v of vouchers) if (v.pin) lines.push([v.label, v.id, v.pin].map(csvCell).join(','));
  return lines.join('\n') + '\n';
}

/**
 * Display status for one voucher from its on-chain record.
 * Returns "open", "expired" (open but past expiry, refundable), "claimed",
 * "refunded" (returned after expiry), "cancelled" (taken back by the sponsor)
 * or "missing".
 */
export function voucherState(onChain, nowSeconds) {
  if (!onChain) return 'missing';
  const status = Number(onChain.status);
  if (status === 1) return 'claimed';
  if (status === 2) return 'refunded';
  if (status === 3) return 'cancelled';
  return Number(nowSeconds) >= Number(onChain.expires_at) ? 'expired' : 'open';
}

/** Counts and totals for a payout run, keyed by display status. */
export function summarize(vouchers) {
  const summary = { open: 0, expired: 0, claimed: 0, refunded: 0, cancelled: 0, missing: 0, unknown: 0 };
  for (const v of vouchers) summary[v.status in summary ? v.status : 'unknown'] += 1;
  return summary;
}
