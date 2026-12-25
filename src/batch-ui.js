import QRCode from 'qrcode';
import { Keypair } from '@stellar/stellar-sdk';
import { EXPIRY_OPTIONS, assetFor, config } from './config.js';
import { amountFromUnits, expiryFromNow } from './lib/amounts.js';
import { chunk, parsePayoutRows, payoutCsv, pinCsv, summarize, voucherState } from './lib/batch.js';
import { PIN_PATTERN, claimUrl, encryptVoucherKey, randomPin, randomVoucherId } from './lib/claim.js';
import { args } from './lib/voucher-client.js';
import { escapeHtml, downloadText, formatTime, setStatus, statusPill, txLink } from './ui.js';
import { invoke, wallet } from './wallet.js';

const STORE_KEY = 'orbit-voucher-payout-runs-v1';
const SAMPLE = 'label, amount\nAda — design bounty, 25\nGrace — docs fix, 10\nLinus — meetup host, 15';
const status = (message, kind) => setStatus(message, kind, '#batch-status');
const CLOSABLE = new Set(['open', 'expired']);

/**
 * Payout runs live only in this browser's localStorage. They hold claim links
 * (and generated PINs), so they are as sensitive as the money they unlock.
 */
const loadRuns = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); } catch { return []; } };
function saveRun(run) {
  const runs = loadRuns().filter((r) => r.id !== run.id);
  runs.unshift(run);
  localStorage.setItem(STORE_KEY, JSON.stringify(runs));
}

let busy = false;
let activeRunId = '';
let reader = null;

/** The VoucherReader used for status reads; set once at startup. */
export const setReader = (value) => { reader = value; };

export function batchPanel() {
  const expiry = EXPIRY_OPTIONS.map((o) => '<option value="' + o.seconds + '"' + (o.selected ? ' selected' : '') + '>' + o.label + '</option>').join('');
  return '<section class="workspace batch-workspace">' +
    '<article class="panel"><div class="panel-head"><div><small>01 · ORGANIZER</small><h2>Batch payout</h2></div><span class="pill">UP TO 100 LINKS</span></div>' +
    '<div id="batch-status" class="statusline" role="status" aria-live="polite">Paste one recipient per line: a label and an amount.</div>' +
    '<label for="batch-rows">Recipients <span>LABEL, AMOUNT · ONE PER LINE</span><textarea id="batch-rows" rows="7" spellcheck="false">' + escapeHtml(SAMPLE) + '</textarea></label>' +
    '<div id="batch-preview" class="batch-preview" aria-live="polite"></div>' +
    '<div class="fields"><label for="batch-asset">Asset <span>TESTNET</span><select id="batch-asset"><option value="XLM">XLM</option><option value="USDC">USDC</option></select></label>' +
    '<label for="batch-expiry">Claim window <span>THEN REFUNDABLE</span><select id="batch-expiry">' + expiry + '</select></label></div>' +
    '<label class="pin-label" for="batch-pin-mode">Claim protection <span>LINK ALONE OR LINK + PIN</span><select id="batch-pin-mode">' +
      '<option value="unique">A unique 12-digit PIN per person (recommended)</option>' +
      '<option value="shared">One PIN for everyone in this run</option>' +
      '<option value="none">No PIN: the link is the money</option></select></label>' +
    '<label class="pin-label hidden" id="batch-pin-wrap" for="batch-pin">Shared PIN <span>8–12 DIGITS · ANNOUNCE IT SEPARATELY</span><input id="batch-pin" type="password" inputmode="numeric" autocomplete="new-password" maxlength="12" placeholder="e.g. a code you read out at the event"></label>' +
    '<p class="fineprint" id="batch-pin-help"></p>' +
    '<button id="batch-create" type="button" class="button primary" disabled>Lock funds & create links <span>↗</span></button>' +
    '<p class="fineprint">Every 20 recipients is one Soroban transaction and one passkey approval. Labels, links and PINs stay in this browser; only amounts and public claim keys go on-chain. You can take back any unclaimed voucher at any time.</p></article>' +
    '<article class="panel" id="batch-dashboard"></article></section>';
}

const PIN_HELP = {
  unique: 'Each link is sealed with its own PIN. Send links by email and PINs by SMS or chat (two CSV files). A leaked link alone cannot be claimed.',
  shared: 'Every link is sealed with the same PIN. Good for events: hand out QR cards, then announce the PIN on stage.',
  none: 'Bearer links: whoever opens a link first can claim it. Fastest, but send each link privately.',
};

export function bindBatchPanel() {
  const rows = document.querySelector('#batch-rows');
  const asset = document.querySelector('#batch-asset');
  const mode = document.querySelector('#batch-pin-mode');
  rows.oninput = asset.onchange = preview;
  mode.onchange = () => {
    document.querySelector('#batch-pin-wrap').classList.toggle('hidden', mode.value !== 'shared');
    document.querySelector('#batch-pin-help').textContent = PIN_HELP[mode.value];
  };
  mode.onchange();
  document.querySelector('#batch-create').onclick = createRun;
  preview();
  activeRunId = activeRunId || loadRuns()[0]?.id || '';
  renderDashboard();
  refreshBatchControls();
}

export function refreshBatchControls() {
  const button = document.querySelector('#batch-create');
  if (!button) return;
  const { rows, errors } = parseCurrent();
  button.disabled = busy || !wallet.address || !rows.length || errors.length > 0;
}

function parseCurrent() {
  const rows = document.querySelector('#batch-rows');
  const symbol = document.querySelector('#batch-asset')?.value || 'XLM';
  return { symbol, ...parsePayoutRows(rows ? rows.value : '', assetFor(symbol).decimals) };
}

function preview() {
  const box = document.querySelector('#batch-preview');
  const { rows, errors, symbol } = parseCurrent();
  const decimals = assetFor(symbol).decimals;
  if (errors.length) {
    box.className = 'batch-preview error';
    box.innerHTML = errors.slice(0, 4).map(escapeHtml).join('<br>');
  } else {
    const total = rows.reduce((sum, row) => sum + row.units, 0n);
    const txs = chunk(rows).length;
    box.className = 'batch-preview';
    box.innerHTML = '<b>' + rows.length + ' recipient' + (rows.length === 1 ? '' : 's') + ' · ' + escapeHtml(amountFromUnits(total, decimals)) + ' ' + symbol + '</b><span>' + txs + ' transaction' + (txs === 1 ? '' : 's') + ' · ' + txs + ' passkey approval' + (txs === 1 ? '' : 's') + '</span>';
  }
  refreshBatchControls();
}

async function createRun() {
  if (busy) return;
  const { rows, errors, symbol } = parseCurrent();
  if (errors.length || !rows.length) return status(errors[0] || 'Add at least one recipient.', 'error');
  const token = assetFor(symbol);
  const pinMode = document.querySelector('#batch-pin-mode').value;
  const sharedPin = document.querySelector('#batch-pin').value.trim();
  if (pinMode === 'shared' && !PIN_PATTERN.test(sharedPin)) return status('Enter an 8–12 digit shared PIN.', 'error');
  let expiresAt;
  try { expiresAt = expiryFromNow(document.querySelector('#batch-expiry').value); }
  catch (error) { return status(error.message, 'error'); }

  busy = true;
  refreshBatchControls();
  const run = {
    id: 'run-' + Date.now().toString(36),
    createdAt: Date.now(),
    asset: symbol,
    sponsor: wallet.address,
    contractId: config.contractId,
    expiresAt: expiresAt.toString(),
    pinMode,
    transactions: [],
    vouchers: [],
  };
  const parts = chunk(rows);
  let sealedCount = 0;
  try {
    for (const [index, part] of parts.entries()) {
      // Seal every link of this chunk before funding it, so funds are never locked behind a link we failed to build.
      const entries = [];
      for (const row of part) {
        const key = Keypair.random();
        const id = randomVoucherId();
        const pin = pinMode === 'unique' ? randomPin(12) : pinMode === 'shared' ? sharedPin : '';
        if (pin) status('Sealing links with PINs… ' + (++sealedCount) + ' of ' + rows.length);
        const payload = pin ? { sealed: await encryptVoucherKey(key.secret(), pin) } : { key: key.secret() };
        entries.push({ ...row, id, key, pin, payload });
      }
      status('Transaction ' + (index + 1) + ' of ' + parts.length + ': approve ' + part.length + ' voucher' + (part.length === 1 ? '' : 's') + ' with your passkey…');
      const result = await invoke('create_batch', args.createBatch({
        sponsor: wallet.address,
        token: token.address,
        expiresAt,
        entries: entries.map((e) => ({ id: e.id, units: e.units, claimKey: e.key.rawPublicKey() })),
      }), 'Batch funding');
      run.transactions.push({ kind: 'create', hash: result.hash });
      for (const e of entries) {
        run.vouchers.push({
          id: e.id,
          label: e.label,
          units: e.units.toString(),
          amount: amountFromUnits(e.units, token.decimals),
          url: claimUrl(location.origin, e.id, e.payload),
          sealed: Boolean(e.pin),
          // Only generated PINs are kept, so the sender can export them. A shared PIN is never stored.
          ...(pinMode === 'unique' ? { pin: e.pin } : {}),
          status: 'open',
        });
      }
      // Save after every funded chunk, so a later failure never loses links to locked funds.
      saveRun(run);
      activeRunId = run.id;
      renderDashboard();
    }
    status(run.vouchers.length + ' claim links ready' + (pinMode === 'unique' ? ', each with its own PIN' : pinMode === 'shared' ? ', sealed with your shared PIN' : '') + '. Funds are locked on Stellar testnet.', 'success');
  } catch (error) {
    status((run.vouchers.length ? run.vouchers.length + ' links were created before this error. ' : '') + (error.message || 'Batch funding failed.'), 'error');
  } finally {
    busy = false;
    refreshBatchControls();
  }
}

const currentRun = () => loadRuns().find((run) => run.id === activeRunId);

function renderDashboard() {
  const panel = document.querySelector('#batch-dashboard');
  if (!panel) return;
  const runs = loadRuns();
  const run = currentRun();
  if (!run) {
    panel.innerHTML = '<div class="panel-head"><div><small>02 · DASHBOARD</small><h2>Your payout runs</h2></div><span class="pill quiet">LOCAL</span></div><div class="empty"><div class="orb">◉</div><h3>No payout runs yet</h3><p>Create a batch to get one claim link per recipient, track who has claimed, and take back what is left.</p></div>';
    return;
  }
  const decimals = assetFor(run.asset).decimals;
  const s = summarize(run.vouchers);
  const sumBy = (...states) => amountFromUnits(run.vouchers.filter((v) => states.includes(v.status)).reduce((t, v) => t + BigInt(v.units), 0n), decimals);
  const closable = run.vouchers.filter((v) => CLOSABLE.has(v.status)).length;
  const hasPins = run.vouchers.some((v) => v.pin);
  const protection = { unique: 'Unique PIN each', shared: 'Shared PIN', none: 'No PIN' }[run.pinMode || 'none'];
  const select = runs.length > 1
    ? '<select id="run-select" aria-label="Payout run">' + runs.map((r) => '<option value="' + escapeHtml(r.id) + '"' + (r.id === run.id ? ' selected' : '') + '>' + escapeHtml(new Date(r.createdAt).toLocaleString() + ' · ' + r.vouchers.length + ' × ' + r.asset) + '</option>').join('') + '</select>'
    : '';
  const warnings = (run.contractId && run.contractId !== config.contractId ? '<p class="fineprint warn">This run used an older contract deployment and cannot be tracked here.</p>' : '') +
    (wallet.address && run.sponsor !== wallet.address ? '<p class="fineprint warn">This run was funded by a different passkey wallet. Connect it to cancel vouchers.</p>' : '');
  panel.innerHTML = '<div class="panel-head"><div><small>02 · DASHBOARD</small><h2>Payout run</h2></div><span class="pill quiet">' + run.vouchers.length + ' × ' + escapeHtml(run.asset) + ' · ' + escapeHtml(protection) + '</span></div>' + select + warnings +
    '<div class="stats"><div><b>' + (s.open + s.expired) + '</b><span>Unclaimed' + (s.expired ? ' · ' + s.expired + ' expired' : '') + '</span></div><div><b>' + s.claimed + '</b><span>Claimed · ' + escapeHtml(sumBy('claimed')) + '</span></div><div><b>' + (s.cancelled + s.refunded) + '</b><span>Returned · ' + escapeHtml(sumBy('cancelled', 'refunded')) + '</span></div><div><b>' + escapeHtml(sumBy('open', 'expired')) + '</b><span>' + escapeHtml(run.asset) + ' still locked</span></div></div>' +
    '<div class="result-bottom"><span>CLAIM WINDOW ENDS</span><b>' + escapeHtml(formatTime(run.expiresAt)) + '</b></div>' +
    '<div class="run-actions"><button type="button" class="button secondary" id="run-refresh">Refresh status</button><button type="button" class="button secondary" id="run-csv">Links CSV</button>' +
      (hasPins ? '<button type="button" class="button secondary" id="run-pins">PINs CSV</button>' : '') +
      '<button type="button" class="button secondary danger" id="run-cancel"' + (closable ? '' : ' disabled') + '>Take back ' + closable + ' unclaimed</button></div>' +
    '<div class="table-wrap"><table class="run-table"><thead><tr><th>Recipient</th><th>Amount</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
    run.vouchers.map((v, i) => '<tr><td>' + escapeHtml(v.label) + (v.sealed ? ' <span class="lock" title="PIN required">🔒</span>' : '') + '</td><td>' + escapeHtml(v.amount) + '</td><td>' + statusPill(v.status) + '</td><td class="row-actions">' +
      (v.status === 'open' ? '<button type="button" class="text-button" data-copy="' + i + '">Copy</button><button type="button" class="text-button" data-qr="' + i + '">QR</button>' : '') +
      (CLOSABLE.has(v.status) ? '<button type="button" class="text-button danger" data-cancel="' + i + '">Cancel</button>' : '') + '</td></tr>').join('') +
    '</tbody></table></div>' +
    '<p class="fineprint">' + run.transactions.map((t, i) => txLink(t.hash, ({ create: 'Funding', cancel: 'Cancel', refund: 'Refund' })[t.kind] + ' tx ' + (i + 1))).join(' · ') + '</p>' +
    '<dialog id="qr-dialog"><img alt=""><p></p><p class="fineprint" id="qr-pin"></p><button type="button" class="button secondary" id="qr-close">Close</button></dialog>';

  const selector = document.querySelector('#run-select');
  if (selector) selector.onchange = () => { activeRunId = selector.value; renderDashboard(); };
  document.querySelector('#run-refresh').onclick = () => refreshRun();
  document.querySelector('#run-csv').onclick = () => downloadText('orbit-payout-' + run.id + '-links.csv', payoutCsv(run.vouchers, run.asset));
  const pins = document.querySelector('#run-pins');
  if (pins) pins.onclick = () => downloadText('orbit-payout-' + run.id + '-pins.csv', pinCsv(run.vouchers));
  document.querySelector('#run-cancel').onclick = () => cancelVouchers(run.vouchers.filter((v) => CLOSABLE.has(v.status)));
  panel.querySelectorAll('[data-cancel]').forEach((button) => button.onclick = () => cancelVouchers([run.vouchers[Number(button.dataset.cancel)]]));
  panel.querySelectorAll('[data-copy]').forEach((button) => button.onclick = async () => {
    const v = run.vouchers[Number(button.dataset.copy)];
    await navigator.clipboard.writeText(v.url);
    status('Link for ' + v.label + ' copied.' + (v.pin ? ' Send the PIN separately.' : ' Send it privately.'), 'success');
  });
  panel.querySelectorAll('[data-qr]').forEach((button) => button.onclick = async () => {
    const v = run.vouchers[Number(button.dataset.qr)];
    const dialog = document.querySelector('#qr-dialog');
    dialog.querySelector('img').src = await QRCode.toDataURL(v.url, { width: 260, margin: 1, color: { dark: '#123b36', light: '#ffffff' } });
    dialog.querySelector('img').alt = 'Claim QR for ' + v.label;
    dialog.querySelector('p').textContent = v.label + ' · ' + v.amount + ' ' + run.asset;
    dialog.querySelector('#qr-pin').textContent = v.sealed ? 'PIN required to claim. Do not show the PIN next to this code.' : 'No PIN: whoever scans this first can claim it.';
    dialog.showModal();
  });
  document.querySelector('#qr-close').onclick = () => document.querySelector('#qr-dialog').close();
}

/** Reads every voucher of the active run from the contract in one simulation per 20. */
export async function refreshRun() {
  const run = currentRun();
  if (!run || !reader) return;
  if (run.contractId && run.contractId !== config.contractId) return status('This run belongs to an older contract deployment.', 'error');
  status('Reading ' + run.vouchers.length + ' vouchers from Stellar…');
  try {
    const [onChain, now] = await Promise.all([reader.getVouchers(run.vouchers.map((v) => v.id)), reader.nowSeconds()]);
    run.vouchers.forEach((v, i) => { v.status = voucherState(onChain[i], now); });
    saveRun(run);
    renderDashboard();
    const s = summarize(run.vouchers);
    status('Status from Stellar: ' + s.claimed + ' claimed, ' + (s.open + s.expired) + ' unclaimed, ' + (s.cancelled + s.refunded) + ' returned.', 'success');
  } catch (error) { status(error.message, 'error'); }
}

/** Takes back open vouchers with cancel_batch: works before or after expiry, one approval per 20. */
async function cancelVouchers(vouchers) {
  if (busy || !vouchers.length) return;
  const run = currentRun();
  if (run.sponsor !== wallet.address) return status('Connect the passkey wallet that funded this run to cancel its vouchers.', 'error');
  const what = vouchers.length === 1 ? 'the voucher for ' + vouchers[0].label : vouchers.length + ' unclaimed vouchers';
  if (!window.confirm('Cancel ' + what + '? The funds return to your wallet and these links stop working.')) return;
  busy = true;
  try {
    const parts = chunk(vouchers.map((v) => v.id));
    for (const [index, part] of parts.entries()) {
      status('Cancel ' + (index + 1) + ' of ' + parts.length + ': approve with your passkey…');
      const result = await invoke('cancel_batch', args.cancelBatch({ sponsor: wallet.address, ids: part }), 'Cancel');
      run.transactions.push({ kind: 'cancel', hash: result.hash });
      saveRun(run);
    }
    busy = false;
    await refreshRun();
  } catch (error) {
    status(error.message || 'Cancel failed.', 'error');
  } finally { busy = false; }
}
