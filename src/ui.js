import { wallet } from './wallet.js';

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const short = (value) => value ? value.slice(0, 6) + '…' + value.slice(-5) : '—';
export const txUrl = (hash) => 'https://stellar.expert/explorer/testnet/tx/' + hash;
export const txLink = (hash, label) => '<a class="explorer" target="_blank" rel="noreferrer" href="' + txUrl(escapeHtml(hash)) + '">' + escapeHtml(label) + ' ↗</a>';
export const formatTime = (seconds) => new Date(Number(seconds) * 1000).toLocaleString();

export function setStatus(message, kind, target = '#status') {
  const node = document.querySelector(target);
  if (!node) return;
  node.className = 'statusline ' + (kind || '');
  node.textContent = message;
}

export const STATUS_LABEL = {
  open: 'Open', expired: 'Expired · refundable', claimed: 'Claimed', refunded: 'Refunded', cancelled: 'Cancelled', missing: 'Not found', unknown: 'Unknown',
};

export function statusPill(status) {
  return '<span class="state state-' + escapeHtml(status) + '">' + escapeHtml(STATUS_LABEL[status] || status) + '</span>';
}

export function header() {
  return '<header class="topbar"><a class="brand" href="/"><b>O</b> orbit<span>voucher</span></a><span class="network"><i></i>STELLAR TESTNET · PASSKEY</span></header>';
}

export function footer() {
  return '<footer><span>One link. One claim. Your money stays on Stellar.</span><a href="https://stellar.expert/explorer/testnet" target="_blank" rel="noreferrer">Testnet explorer ↗</a></footer>';
}

/** Wallet box and create/connect buttons. Wire them with bindWalletControls. */
export function walletControls() {
  return '<div class="wallet hidden" data-wallet></div><div class="wallet-actions"><button type="button" class="button secondary" data-create-wallet>Create passkey wallet</button><button type="button" class="text-button" data-connect-wallet>Connect existing passkey</button></div>';
}

export function showWallet(root = document) {
  root.querySelectorAll('[data-wallet]').forEach((box) => {
    if (!wallet.address) return;
    box.classList.remove('hidden');
    box.innerHTML = '<div><small>PASSKEY WALLET</small><b>' + escapeHtml(short(wallet.address)) + '</b></div><span class="gas-badge">FEES SPONSORED</span>';
  });
  if (wallet.address) root.querySelectorAll('[data-create-wallet]').forEach((button) => button.classList.add('hidden'));
}

export function downloadText(filename, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
