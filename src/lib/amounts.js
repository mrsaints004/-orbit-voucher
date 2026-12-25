const MAX_I128 = (2n ** 127n) - 1n;

/** Parses a decimal string such as "12.5" into integer token units. */
export function parseTokenAmount(value, decimals) {
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) throw new Error('Enter a positive amount using digits and a decimal point.');
  const fraction = match[2] || '';
  if (fraction.length > decimals) throw new Error('This asset supports up to ' + decimals + ' decimal places.');
  const units = BigInt(match[1]) * (10n ** BigInt(decimals)) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
  if (units <= 0n) throw new Error('Enter an amount greater than zero.');
  if (units > MAX_I128) throw new Error('That amount is too large.');
  return units;
}

/** Formats integer token units as a decimal string without trailing zeros. */
export function amountFromUnits(units, decimals) {
  const raw = BigInt(units).toString().padStart(decimals + 1, '0');
  const whole = raw.slice(0, -decimals) || '0';
  const fraction = raw.slice(-decimals).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

/** Unix expiry in whole seconds. `seconds` comes from the expiry picker. */
export function expiryFromNow(seconds, nowMs = Date.now()) {
  const span = Math.round(Number(seconds));
  if (!Number.isFinite(span) || span <= 0) throw new Error('Choose an expiry in the future.');
  return BigInt(Math.floor(nowMs / 1000) + span);
}
