/** Coin-info provider: mobee. Split out so a per-exchange bundle imports only its own. */
import { requestJson, log } from '../store';
import {
  CACHE_TTL,
  asBool,
  coinsDeposit,
  coinsWithdraw,
  listOf,
  num,
  readCache,
  unavailable,
  writeCache,
  type ChainInfo,
  type CoinInfo,
} from './common';

// --- mobee ---------------------------------------------------------------

/**
 * Mobee has no chain list. Every extra network is its own pseudo currency with
 * a numeric suffix: USDT is BNB Smart Chain, USDT1 is Tron, USDT3 is Ethereum...
 * Mobee's own fee page strips the digits the same way. The suffixed entries are
 * never tradable, so a tradable one is a real coin whose ticker ends in a digit.
 */
function isNetworkOf(row: any, coin: string): boolean {
  const name = String(row?.shortName ?? '').trim().toUpperCase();
  if (name === coin) return true;
  return name.replace(/\d+$/, '') === coin && !asBool(row?.tradeEnabled, false);
}

/** Tokenised stocks carry a sentence: "Deposits & withdrawals use X contract on SOL". */
function networkName(row: any): string {
  const name = String(row?.networkName ?? '').trim();
  return name.match(/\bcontract on (.+)$/i)?.[1] ?? (name || String(row?.fullName ?? row?.shortName ?? '').trim());
}

/** Minimum withdrawal per currency. It is the same for every KYC level; the maximum is not. */
function minWithdrawals(limitsBody: any): Map<string, number | null> {
  const result = new Map<string, number | null>();
  for (const row of listOf(limitsBody?.data)) {
    // Mobee pads the names: "ADA       ".
    const name = String(row?.currency ?? '').trim().toUpperCase();
    if (name && !result.has(name)) result.set(name, num(row?.minWithdrawalLimit) || null);
  }
  return result;
}

/** Rupiah price from Mobee's own books: COIN/IDR, else COIN/USDT × USDT/IDR. */
export function mobeePriceIdr(summaryBody: any, coin: string): number | null {
  const last = (key: string): number | null => num(summaryBody?.data?.[key]?.Last) || null;
  const direct = last(`IDR_${coin}`);
  if (direct) return direct;
  const usdt = last(`USDT_${coin}`);
  const usdtIdr = last('IDR_USDT');
  return usdt && usdtIdr ? usdt * usdtIdr : null;
}

/**
 * Normalise Mobee's public payloads (all on api.mobee.com):
 *
 *   GET /api/CurrencySettings
 *     -> { data: [{ shortName, networkName, depositEnabled, withdrawalEnabled,
 *          withdrawalServiceChargeType, withdrawalServiceChargeFixed, ... }] }
 *   GET /api/Get_Withdrawal_Limits?type=Exclusive
 *     -> { data: [{ currency, kycLevel, minWithdrawalLimit, ... }] }
 *   GET /market/get-market-summary
 *     -> { data: { IDR_ADA: { Last }, USDT_ADA: { Last } } }
 */
export function mobeeInfoFrom(settingsBody: any, limitsBody: any, summaryBody: any, coin: string): CoinInfo {
  const symbol = coin.toUpperCase();
  const minimums = minWithdrawals(limitsBody);

  const chains: ChainInfo[] = listOf(settingsBody?.data)
    .filter((row) => isNetworkOf(row, symbol))
    .map((row) => {
      const enabled = asBool(row?.currencyEnabled, true);
      const percent = num(row?.withdrawalServiceChargePercentage);
      return {
        name: networkName(row),
        deposit: enabled && asBool(row?.depositEnabled, false),
        withdraw: enabled && asBool(row?.withdrawalEnabled, false),
        depositDelayed: false,
        withdrawDelayed: false,
        fee: num(
          row?.withdrawalServiceChargeType === 'Fixed'
            ? row?.withdrawalServiceChargeFixed
            : row?.withdrawalServiceCharge,
        ),
        feePercent: percent || null,
        minWithdraw: minimums.get(String(row?.shortName ?? '').trim().toUpperCase()) ?? null,
        maxWithdraw: null,
      };
    });

  return {
    coin,
    deposit: coinsDeposit(chains),
    withdraw: coinsWithdraw(chains),
    chains,
    priceUsdt: null,
    priceIdr: mobeePriceIdr(summaryBody, symbol),
    source: 'mobee:CurrencySettings',
    updatedAt: Date.now(),
    needsLogin: false,
  };
}

// --- fetching ------------------------------------------------------------

const API = 'https://api.mobee.com';

/** Both payloads cover every coin (~250-300 kB), so keep one copy for ten minutes. */
const payloads = new Map<string, { at: number; body: any }>();

async function allCoins(path: string, force: boolean): Promise<any> {
  const cached = payloads.get(path);
  if (!force && cached && Date.now() - cached.at < CACHE_TTL) return cached.body;
  const body = await requestJson(`${API}${path}`, 20000);
  payloads.set(path, { at: Date.now(), body });
  return body;
}

export async function getMobeeCoinInfo(coin: string, force = false): Promise<CoinInfo> {
  if (!force) {
    const cached = readCache('mobee', coin);
    if (cached) return cached;
  }

  // Limits and prices only decorate the rows; the panel works without them.
  const optional = (request: Promise<any>, label: string): Promise<any> =>
    request.catch((error) => {
      log(`mobee ${label} failed`, error);
      return null;
    });

  const [settings, limits, summary] = await Promise.all([
    optional(allCoins('/api/CurrencySettings', force), 'CurrencySettings'),
    optional(allCoins('/api/Get_Withdrawal_Limits?type=Exclusive', force), 'Get_Withdrawal_Limits'),
    optional(requestJson(`${API}/market/get-market-summary`), 'get-market-summary'),
  ]);

  if (!Array.isArray(settings?.data)) {
    payloads.delete('/api/CurrencySettings');
    return unavailable(coin, 'Mobee asset API unreachable');
  }

  const info = mobeeInfoFrom(settings, limits, summary, coin);
  if (!info.chains.length) info.error = 'Coin is not listed on Mobee';
  writeCache('mobee', coin, info);
  return info;
}
