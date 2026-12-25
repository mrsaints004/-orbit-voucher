import QRCode from 'qrcode';
import { Keypair } from '@stellar/stellar-sdk';
import { EXPIRY_OPTIONS, assetFor, config } from './config.js';
import { amountFromUnits, expiryFromNow } from './lib/amounts.js';
import { chunk, parsePayoutRows, payoutCsv, summarize, voucherState } from './lib/batch.js';
import { claimUrl, randomVoucherId } from './lib/claim.js';
import { args } from './lib/voucher-client.js';
import { escapeHtml, downloadText, formatTime, setStatus, statusPill, txLink } from './ui.js';
import { invoke, wallet } from './wallet.js';

const STORE_KEY = 'orbit-voucher-payout-runs-v1';
const SAMPLE = 'label, amount\nAda — design bounty, 25\nGrace — docs fix, 10\nLinus — meetup host, 15';
const status = (message, kind) => setStatus(message, kind, '#batch-status');

/**
 * Payout runs live only in this browser's localStorage. They hold claim links,
 * so they are as sensitive as the money they unlock.
 */
const loadRuns = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); } catch { return []; } };
const saveRuns = (runs) => localStorage.setItem(STORE_KEY, JSON.stringify(runs));
function saveRun(run) {
  const runs = loadRuns().filter((r) => r.id !== run.id);
  runs.unshift(run);
  saveRuns(runs);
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
    '<button id="batch-create" type="button" class="button primary" disabled>Lock funds & create links <span>↗</span></button>' +
    '<p class="fineprint">Every 20 recipients is one Soroban transaction and one passkey approval. Labels and links stay in this browser; only amounts and public claim keys go on-chain. Batch links are bearer links: send each one privately.</p></article>' +
    '<article class="panel" id="batch-dashboard"></article></section>';
}

export function bindBatchPanel() {
  const rows = document.querySelector('#batch-rows');
  const asset = document.querySelector('#batch-asset');
  rows.oninput = asset.onchange = preview;
  document.querySelector('#batch-create').onclick = createRun;
  preview();
  const runs = loadRuns();
  activeRunId = activeRunId || runs[0]?.id || '';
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
    transactions: [],
    vouchers: [],
  };
  const parts = chunk(rows);
  try {
    for (const [index, part] of parts.entries()) {
      status('Transaction ' + (index + 1) + ' of ' + parts.length + ': approve ' + part.length + ' voucher' + (part.length === 1 ? '' : 's') + ' with your passkey…');
      const entries = part.map((row) => ({ ...row, id: randomVoucherId(), key: Keypair.random() }));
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
          url: claimUrl(location.origin, e.id, { key: e.key.secret() }),
          status: 'open',
        });
      }
      // Save after every funded chunk, so a later failure never loses links to locked funds.
      saveRun(run);
      activeRunId = run.id;
      renderDashboard();
    }
    status(run.vouchers.length + ' claim links ready. Funds are locked on Stellar testnet.', 'success');
  } catch (error) {
    status((run.vouchers.length ? run.vouchers.length + ' links were created before this error. ' : '') + (error.message || 'Batch funding failed.'), 'error');
  } finally {
    busy = false;
    refreshBatchControls();
  }
}

function currentRun() {
  return loadRuns().find((run) => run.id === activeRunId);
}

function renderDashboard() {
  const panel = document.querySelector('#batch-dashboard');
  if (!panel) return;
  const runs = loadRuns();
  const run = currentRun();
  if (!run) {
    panel.innerHTML = '<div class="panel-head"><div><small>02 · DASHBOARD</small><h2>Your payout runs</h2></div><span class="pill quiet">LOCAL</span></div><div class="empty"><div class="orb">◉</div><h3>No payout runs yet</h3><p>Create a batch to get one claim link per recipient, track who has claimed, and sweep back what is left.</p></div>';
    return;
  }
  const decimals = assetFor(run.asset).decimals;
  const s = summarize(run.vouchers);
  const sumBy = (state) => amountFromUnits(run.vouchers.filter((v) => v.status === state).reduce((t, v) => t + BigInt(v.units), 0n), decimals);
  const select = runs.length > 1
    ? '<select id="run-select" aria-label="Payout run">' + runs.map((r) => '<option value="' + escapeHtml(r.id) + '"' + (r.id === run.id ? ' selected' : '') + '>' + escapeHtml(new Date(r.createdAt).toLocaleString() + ' · ' + r.vouchers.length + ' × ' + r.asset) + '</option>').join('') + '</select>'
    : '';
  const contractNote = run.contractId && run.contractId !== config.contractId
    ? '<p class="fineprint warn">This run used an older contract deployment and cannot be tracked here.</p>' : '';
  panel.innerHTML = '<div class="panel-head"><div><small>02 · DASHBOARD</small><h2>Payout run</h2></div><span class="pill quiet">' + run.vouchers.length + ' × ' + escapeHtml(run.asset) + '</span></div>' + select + contractNote +
    '<div class="stats"><div><b>' + s.open + '</b><span>Open</span></div><div><b>' + s.claimed + '</b><span>Claimed · ' + escapeHtml(sumBy('claimed')) + '</span></div><div><b>' + s.expired + '</b><span>Refundable</span></div><div><b>' + s.refunded + '</b><span>Refunded · ' + escapeHtml(sumBy('refunded')) + '</span></div></div>' +
    '<div class="result-bottom"><span>CLAIM WINDOW ENDS</span><b>' + escapeHtml(formatTime(run.expiresAt)) + '</b></div>' +
    '<div class="run-actions"><button type="button" class="button secondary" id="run-refresh">Refresh status</button><button type="button" class="button secondary" id="run-csv">Download CSV</button><button type="button" class="button secondary" id="run-refund"' + (s.expired ? '' : ' disabled') + '>Refund ' + s.expired + ' expired</button></div>' +
    '<div class="table-wrap"><table class="run-table"><thead><tr><th>Recipient</th><th>Amount</th><th>Status</th><th><span class="sr-only">Link</span></th></tr></thead><tbody>' +
    run.vouchers.map((v, i) => '<tr><td>' + escapeHtml(v.label) + '</td><td>' + escapeHtml(v.amount) + '</td><td>' + statusPill(v.status) + '</td><td class="row-actions">' +
      (v.status === 'open' ? '<button type="button" class="text-button" data-copy="' + i + '">Copy link</button><button type="button" class="text-button" data-qr="' + i + '">QR</button>' : '') + '</td></tr>').join('') +
    '</tbody></table></div>' +
    '<p class="fineprint">' + run.transactions.map((t, i) => txLink(t.hash, (t.kind === 'refund' ? 'Refund' : 'Funding') + ' tx ' + (i + 1))).join(' · ') + '</p>' +
    '<dialog id="qr-dialog"><img alt=""><p></p><button type="button" class="button secondary" id="qr-close">Close</button></dialog>';

  const selector = document.querySelector('#run-select');
  if (selector) selector.onchange = () => { activeRunId = selector.value; renderDashboard(); };
  document.querySelector('#run-refresh').onclick = () => refreshRun();
  document.querySelector('#run-csv').onclick = () => downloadText('orbit-payout-' + run.id + '.csv', payoutCsv(run.vouchers, run.asset));
  document.querySelector('#run-refund').onclick = refundExpired;
  panel.querySelectorAll('[data-copy]').forEach((button) => button.onclick = async () => {
    await navigator.clipboard.writeText(run.vouchers[Number(button.dataset.copy)].url);
    status('Link for ' + run.vouchers[Number(button.dataset.copy)].label + ' copied. Send it privately.', 'success');
  });
  panel.querySelectorAll('[data-qr]').forEach((button) => button.onclick = async () => {
    const v = run.vouchers[Number(button.dataset.qr)];
    const dialog = document.querySelector('#qr-dialog');
    dialog.querySelector('img').src = await QRCode.toDataURL(v.url, { width: 260, margin: 1, color: { dark: '#123b36', light: '#ffffff' } });
    dialog.querySelector('img').alt = 'Claim QR for ' + v.label;
    dialog.querySelector('p').textContent = v.label + ' · ' + v.amount + ' ' + run.asset;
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
    status('Status updated from Stellar: ' + s.claimed + ' claimed, ' + s.open + ' open, ' + s.expired + ' refundable, ' + s.refunded + ' refunded.', 'success');
  } catch (error) { status(error.message, 'error'); }
}

async function refundExpired() {
  if (busy) return;
  const run = currentRun();
  const ids = run.vouchers.filter((v) => v.status === 'expired').map((v) => v.id);
  if (!ids.length) return status('Nothing is refundable yet. Refresh after the claim window ends.', 'error');
  busy = true;
  try {
    const parts = chunk(ids);
    for (const [index, part] of parts.entries()) {
      status('Refund ' + (index + 1) + ' of ' + parts.length + ': approve with your passkey…');
      const result = await invoke('refund_batch', args.refundBatch({ ids: part }), 'Refund');
      run.transactions.push({ kind: 'refund', hash: result.hash });
      saveRun(run);
    }
    busy = false;
    await refreshRun();
  } catch (error) {
    status(error.message || 'Refund failed.', 'error');
  } finally { busy = false; }
}
