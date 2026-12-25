const env = import.meta.env;

export const config = {
  rpcUrl: env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org',
  networkPassphrase: env.VITE_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015',
  contractId: env.VITE_CONTRACT_ID || '',
  nativeToken: env.VITE_NATIVE_TOKEN_CONTRACT || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  usdcToken: env.VITE_USDC_TOKEN_CONTRACT || 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  accountWasmHash: env.VITE_ACCOUNT_WASM_HASH || '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
  webauthnVerifier: env.VITE_WEBAUTHN_VERIFIER_ADDRESS || 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  relayerUrl: env.VITE_RELAYER_URL || 'https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev',
};

export const ASSETS = {
  XLM: { symbol: 'XLM', address: config.nativeToken, decimals: 7 },
  USDC: { symbol: 'USDC', address: config.usdcToken, decimals: 6 },
};

export const assetFor = (symbol) => ASSETS[symbol] || ASSETS.XLM;

export function assetByAddress(address) {
  return Object.values(ASSETS).find((asset) => asset.address === String(address))
    || { symbol: 'TOKEN', address: String(address), decimals: 7 };
}

/** Expiry choices, in seconds. */
export const EXPIRY_OPTIONS = [
  { seconds: 60, label: '1 minute (demo)' },
  { seconds: 3600, label: '1 hour' },
  { seconds: 86400, label: '24 hours', selected: true },
  { seconds: 604800, label: '7 days' },
  { seconds: 2592000, label: '30 days' },
];
