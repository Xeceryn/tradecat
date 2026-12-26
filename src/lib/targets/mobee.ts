/** Mobee-only runtime: the deposit/withdraw panel. Its books are already in rupiah. */
import { getMobeeCoinInfo } from '../coininfo/mobee';
import type { SiteRuntime } from '../runtime';

export const mobeeRuntime: SiteRuntime = {
  site: () => 'mobee',
  mountBook: () => null,
  getCoinInfo: (_site, coin, force) => getMobeeCoinInfo(coin, force),
  showPanel: () => true,
};
