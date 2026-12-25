import { Buffer } from 'buffer';
globalThis.Buffer = globalThis.Buffer || Buffer;

import QRCode from 'qrcode';
import { Keypair } from '@stellar/stellar-sdk';
import { EXPIRY_OPTIONS, assetByAddress, assetFor, config } from './config.js';
import { amountFromUnits, expiryFromNow, parseTokenAmount } from './lib/amounts.js';
import { voucherState } from './lib/batch.js';
import { PIN_PATTERN, claimUrl, decryptVoucherKey, encryptVoucherKey, randomVoucherId, signClaim } from './lib/claim.js';
import { VoucherReader, args } from './lib/voucher-client.js';
import { batchPanel, bindBatchPanel, refreshBatchControls, setReader } from './batch-ui.js';
import {
  escapeHtml, footer, formatTime, header, setStatus, showWallet, txLink, walletControls,
} from './ui.js';
import { connectWallet, createWallet, invoke, onWalletChange, restoreWallet, wallet } from './wallet.js';
import './style.css';

const app = document.querySelector('#app');
const reader = new VoucherReader(config);
setReader(reader);
let busy = false;

const claimParams = () => new URLSearchParams(location.hash.replace(/^#claim\??/, ''));
const isClaimPage = () => location.hash.startsWith('#claim');
const isBatchMode = () => location.hash === '#batch';

function render() {
  if (isClaimPage()) renderClaim(claimParams());
  else renderSender();
  bindWalletButtons();
  showWallet();
}

function bindWalletButtons() {
  document.querySelectorAll('[data-create-wallet]').forEach((button) => button.onclick = async () => {
    if (busy) return;
    busy = true; button.disabled = true;
    setStatus('Your device will ask you to create a passkey…');
    try {
      await createWallet(isClaimPage() ? 'recipient' : 'sender');
      setStatus('Passkey wallet ready on Stellar testnet. Fees are sponsored.', 'success');
    } catch (error) {
      button.disabled = false;
      setStatus(error.message || 'Passkey setup failed.', 'error');
    } finally { busy = false; }
  });
  document.querySelectorAll('[data-connect-wallet]').forEach((button) => button.onclick = async () => {
    if (busy) return;
    busy = true;
    setStatus('Connect your passkey…');
    try {
      await connectWallet();
      setStatus('Passkey wallet connected. Transaction fees are sponsored.', 'success');
    } catch (error) { setStatus(error.message || 'Passkey connection failed.', 'error'); }
    finally { busy = false; }
  });
}

onWalletChange(() => {
  showWallet();
  const single = document.querySelector('#create-voucher');
  if (single) single.disabled = !wallet.address;
  refreshBatchControls();
  const claim = document.querySelector('#claim-voucher');
  if (claim && claim.dataset.ready === 'true') claim.disabled = false;
});

// ——— Sender ———

function renderSender() {
  const batch = isBatchMode();
  const tabs = '<nav class="mode-tabs" aria-label="Voucher mode"><a href="#" class="' + (batch ? '' : 'active') + '"' + (batch ? '' : ' aria-current="page"') + '>Single voucher</a><a href="#batch" class="' + (batch ? 'active' : '') + '"' + (batch ? ' aria-current="page"' : '') + '>Batch payout</a></nav>';
  const shared = '<div class="sender-wallet panel slim"><div id="status" class="statusline" role="status" aria-live="polite">Create a passkey wallet, or connect one you already use.</div>' + walletControls() + '</div>';
  app.innerHTML = '<main class="shell">' + header() +
    '<section class="hero"><div class="eyebrow">' + (batch ? 'Pay a whole community, no wallets required' : 'A digital dollar gift, no wallet app required') + '</div><h1>' + (batch ? 'One run.<br><em>Many payouts.</em>' : 'Send a little<br><em>orbit of value.</em>') + '</h1><p class="lede">' +
    (batch ? 'Paste a list of names and amounts. Get one claim link per person, see who has claimed, and sweep back the rest after the window closes.' : 'Fund a voucher. Share its link privately. Your recipient claims with a passkey, and the contract pays once or returns expired funds.') +
    '</p></section>' + tabs + shared + (batch ? batchPanel() : singlePanel()) + howItWorks() + footer() + '</main>';
  if (batch) bindBatchPanel();
  else bindSinglePanel();
}

function singlePanel() {
  const expiry = EXPIRY_OPTIONS.map((o) => '<option value="' + o.seconds + '"' + (o.selected ? ' selected' : '') + '>' + o.label + '</option>').join('');
  return '<section class="workspace"><article class="panel"><div class="panel-head"><div><small>01 · SENDER</small><h2>Create a voucher</h2></div><span class="pill">PASSKEY WALLET</span></div>' +
    '<div class="fields"><label for="amount">Amount <span>TESTNET ASSET</span><div class="amount-row"><input id="amount" type="text" inputmode="decimal" autocomplete="off" value="5" aria-describedby="amount-help"><select id="asset" aria-label="Voucher asset"><option value="XLM">XLM</option><option value="USDC">USDC</option></select></div><span id="amount-help">Up to 7 decimals for XLM and 6 for USDC.</span></label>' +
    '<label for="expiry">Expiry <span>TIME</span><select id="expiry">' + expiry + '</select></label></div>' +
    '<label class="pin-label" for="pin">Optional claim PIN <span>8–12 DIGITS · SHARE SEPARATELY</span><input id="pin" type="password" inputmode="numeric" autocomplete="new-password" minlength="8" maxlength="12" placeholder="Leave blank for bearer voucher"></label>' +
    '<button id="create-voucher" type="button" class="button primary"' + (wallet.address ? '' : ' disabled') + '>Lock funds & create QR <span>↗</span></button>' +
    '<p class="fineprint">A PIN encrypts the claim key in the link. Share the PIN separately. Short PINs can be guessed offline. Testnet only.</p><p class="fineprint">USDC vouchers require testnet USDC in this passkey wallet. <a href="https://faucet.circle.com/" target="_blank" rel="noreferrer">Get test USDC ↗</a></p></article>' +
    '<article class="panel" id="result"><div class="panel-head"><div><small>02 · RECIPIENT</small><h2>Your claim code</h2></div><span class="pill quiet">ONE-TIME</span></div><div class="empty"><div class="orb">◉</div><h3>Your voucher will appear here</h3><p>Copy the claim link into a private browser window to test the recipient flow.</p></div></article></section>';
}

function howItWorks() {
  return '<section class="how"><div><small>PASSKEY · SOROBAN · USDC</small><h2>Scan. Authenticate.<br><em>Receive.</em></h2></div><div><p><b>01</b> Sender locks XLM or USDC in a Soroban contract.</p><p><b>02</b> Recipient opens the link and creates a passkey wallet in the browser.</p><p><b>03</b> A relayer sponsors fees; unclaimed funds return to the sender after expiry.</p></div></section>';
}

function bindSinglePanel() {
  document.querySelector('#create-voucher').onclick = createVoucher;
}

async function createVoucher() {
  if (busy) return;
  const symbol = document.querySelector('#asset').value;
  const token = assetFor(symbol);
  const pin = document.querySelector('#pin').value.trim();
  let units; let expiresAt;
  try {
    units = parseTokenAmount(document.querySelector('#amount').value, token.decimals);
    expiresAt = expiryFromNow(document.querySelector('#expiry').value);
  } catch (error) { return setStatus(error.message, 'error'); }
  if (pin && !PIN_PATTERN.test(pin)) return setStatus('Use an 8–12 digit PIN, and share it separately from the QR.', 'error');

  busy = true;
  const button = document.querySelector('#create-voucher');
  button.disabled = true;
  setStatus('Locking funds through your passkey wallet…');
  try {
    const claimKey = Keypair.random();
    const id = randomVoucherId();
    const result = await invoke('create', args.create({
      id, sponsor: wallet.address, token: token.address, units, expiresAt, claimKey: claimKey.rawPublicKey(),
    }), 'Voucher funding');
    const payload = pin ? { sealed: await encryptVoucherKey(claimKey.secret(), pin) } : { key: claimKey.secret() };
    const url = claimUrl(location.origin, id, payload);
    const qr = await QRCode.toDataURL(url, { width: 248, margin: 1, color: { dark: '#123b36', light: '#ffffff' } });
    document.querySelector('#result').innerHTML = '<div class="panel-head"><div><small>VOUCHER ' + escapeHtml(id) + '</small><h2>Ready to share</h2></div><span class="pill quiet">' + escapeHtml(amountFromUnits(units, token.decimals)) + ' ' + symbol + '</span></div>' +
      '<div class="qr-result"><img src="' + qr + '" alt="QR code for voucher ' + escapeHtml(id) + '"><div><h3>One code. One claim.</h3><p>' + (pin ? 'PIN protected. Send the PIN through a different channel.' : 'Bearer voucher. Anyone with the link can claim first.') + '</p><button id="copy-link" class="button secondary">Copy claim link</button>' + txLink(result.hash, 'View funding transaction') + '</div></div>' +
      '<div class="result-bottom"><span>EXPIRES</span><b>' + escapeHtml(formatTime(expiresAt)) + '</b></div><button id="cancel-voucher" class="button secondary refund-button danger">Take back now (cancel voucher)</button><p id="cancel-result" class="fineprint">Link leaked or sent to the wrong person? Cancel at any time before it is claimed and the funds return to you.</p>';
    document.querySelector('#copy-link').onclick = async () => { await navigator.clipboard.writeText(url); setStatus('Claim link copied. Open it in a second window.', 'success'); };
    document.querySelector('#cancel-voucher').onclick = () => cancelVoucher(id);
    setStatus('Voucher funded on Stellar testnet.', 'success');
  } catch (error) { setStatus(error.message || 'Voucher creation failed.', 'error'); }
  finally { busy = false; button.disabled = !wallet.address; }
}

async function cancelVoucher(id) {
  if (busy) return;
  if (!window.confirm('Cancel this voucher? The funds return to your wallet and the link stops working.')) return;
  busy = true;
  const button = document.querySelector('#cancel-voucher');
  button.disabled = true;
  setStatus('Cancelling the voucher…');
  try {
    const result = await invoke('cancel', args.cancel({ id }), 'Cancel');
    document.querySelector('#cancel-result').innerHTML = 'Cancelled. The funds are back in your wallet. ' + txLink(result.hash, 'View cancel transaction');
    button.textContent = 'Voucher cancelled';
    setStatus('Voucher cancelled. The claim link no longer works.', 'success');
  } catch (error) {
    button.disabled = false;
    const text = error.message || '';
    setStatus(/#4\b|AlreadyClaimed/.test(text) ? 'Too late: this voucher was already claimed.' : (text || 'Cancel failed.'), 'error');
  } finally { busy = false; }
}

// ——— Recipient ———

function renderClaim(params) {
  const id = params.get('id') || '';
  const sealed = params.get('sealed') || '';
  const key = params.get('key') || '';
  const complete = Boolean(id && (key || sealed));
  app.innerHTML = '<main class="shell claim-shell">' + header() +
    '<section class="hero"><div class="eyebrow">A voucher is orbiting your way</div><h1>Claim your<br><em>piece of value.</em></h1><p class="lede">No app or browser extension needed. Your device\'s passkey becomes your Stellar wallet.</p></section>' +
    '<section class="panel claim-panel"><div class="panel-head"><div><small>VOUCHER ' + escapeHtml(id || '—') + '</small><h2>One passkey away</h2></div><span class="pill">TESTNET</span></div>' +
    '<div id="voucher-details" class="voucher-details" aria-live="polite"></div>' +
    '<div id="status" class="statusline" role="status" aria-live="polite">' + (complete ? 'Checking this voucher on Stellar…' : 'This claim link is incomplete. Ask the sender to resend it.') + '</div>' + walletControls() +
    (sealed ? '<label class="pin-label claim-pin" for="claim-pin">Voucher PIN<input id="claim-pin" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="Enter the PIN shared by the sender"></label>' : '') +
    '<button id="claim-voucher" type="button" class="button primary" disabled>Claim voucher <span>↗</span></button><p class="fineprint">This is a testnet smart-account flow; your browser or device shows the passkey prompt. Fees are paid by a relayer.</p></section>' + footer() + '</main>';
  document.querySelector('#claim-voucher').onclick = () => claimVoucher(id, key, sealed);
  if (complete) loadVoucherDetails(id);
}

async function loadVoucherDetails(id) {
  const details = document.querySelector('#voucher-details');
  const button = document.querySelector('#claim-voucher');
  if (!details) return;
  details.className = 'voucher-details';
  details.textContent = 'Checking voucher on Stellar…';
  try {
    const [voucher, now] = await Promise.all([reader.getVoucher(id), reader.nowSeconds()]);
    const token = assetByAddress(voucher.token);
    const state = voucherState(voucher, now);
    const amount = amountFromUnits(voucher.amount, token.decimals);
    const message = {
      open: 'Verified on Stellar · claim before ' + formatTime(voucher.expires_at),
      claimed: 'Already claimed',
      refunded: 'Expired and refunded to the sender',
      cancelled: 'Cancelled by the sender',
      expired: 'Expired · the sender can refund it',
    }[state];
    details.className = 'voucher-details ' + (state === 'open' ? 'verified' : 'inactive');
    details.innerHTML = '<b>' + escapeHtml(amount) + ' ' + escapeHtml(token.symbol) + '</b><span>' + escapeHtml(message) + '</span>';
    button.dataset.ready = String(state === 'open');
    button.disabled = !(state === 'open' && wallet.address);
    if (state === 'open') setStatus(wallet.address ? 'Ready to claim to your passkey wallet.' : 'This voucher is waiting for you. Create a passkey wallet to claim it.', 'success');
    else setStatus('This voucher can no longer be claimed.', 'error');
  } catch (error) {
    details.className = 'voucher-details inactive';
    details.textContent = error.message + ' ';
    const retry = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: 'Retry' });
    retry.onclick = () => loadVoucherDetails(id);
    details.appendChild(retry);
    setStatus('Could not verify this voucher yet.', 'error');
  }
}

async function claimVoucher(id, keySecret, sealed) {
  if (busy || !id) return;
  busy = true;
  const button = document.querySelector('#claim-voucher');
  button.disabled = true;
  setStatus('Unlocking the voucher and signing the claim…');
  try {
    const [voucher, now] = await Promise.all([reader.getVoucher(id), reader.nowSeconds()]);
    if (voucherState(voucher, now) !== 'open') throw new Error('This voucher can no longer be claimed.');
    let secret = keySecret;
    if (sealed) {
      const pin = document.querySelector('#claim-pin').value.trim();
      if (!PIN_PATTERN.test(pin)) throw new Error('Enter the 8–12 digit PIN shared by the sender.');
      secret = await decryptVoucherKey(sealed, pin);
    }
    const signature = signClaim(Keypair.fromSecret(secret), id, wallet.address);
    const result = await invoke('claim', args.claim({ id, recipient: wallet.address, signature }), 'Claim');
    const token = assetByAddress(voucher.token);
    document.querySelector('#voucher-details').className = 'voucher-details verified';
    document.querySelector('#voucher-details').innerHTML = '<b>' + escapeHtml(amountFromUnits(voucher.amount, token.decimals)) + ' ' + escapeHtml(token.symbol) + ' received</b><span>Paid to your passkey wallet · ' + txLink(result.hash, 'View claim transaction') + '</span>';
    setStatus('Claim confirmed on Stellar testnet.', 'success');
    button.textContent = 'Voucher claimed';
    button.dataset.ready = 'false';
  } catch (error) {
    button.disabled = false;
    setStatus(error.message || 'Claim failed.', 'error');
  } finally { busy = false; }
}

window.addEventListener('hashchange', render);
render();
restoreWallet().then((address) => {
  if (!address) return;
  if (isClaimPage()) loadVoucherDetails(claimParams().get('id') || '');
  else setStatus('Passkey wallet restored. Transaction fees are sponsored.', 'success');
});
