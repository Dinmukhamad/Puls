import { buildQuery, request } from "./client";
import type { Page } from "./types";

/** Coins bought for money (docs/COIN_PURCHASE.md). Card data never passes through Puls. */
export interface CoinPackage {
  id: number;
  code: string;
  title: string;
  coins: number;
  price_tenge: number;
  is_active: boolean;
  sort_order: number;
}
export type CoinOrderStatus = "pending" | "paid" | "failed";
export interface CoinOrder {
  public_id: string;
  coins: number;
  amount_tenge: number;
  status: CoinOrderStatus;
  testing: boolean;
  failure_reason: string | null;
  created_at: string;
  paid_at: string | null;
  /** The payment page of a pending order, to come back to a payment already started. */
  redirect_url: string | null;
}
export interface CoinShop {
  enabled: boolean;
  /** "demo": Puls's own demo payment page, no money; "freedompay": real payments. */
  provider: "demo" | "freedompay" | null;
  testing: boolean;
  can_buy: boolean;
  coin_rate_tenge: number;
  packages: CoinPackage[];
  orders: CoinOrder[];
}
export interface CoinOrderAdmin extends CoinOrder {
  id: number;
  user_id: number;
  full_name: string;
  provider: string;
  provider_payment_id: string | null;
}
export type CoinPackageInput = Pick<CoinPackage, "title" | "coins" | "price_tenge" | "is_active" | "sort_order"> & { code?: string };

export const coinsApi = {
  shop: () => request<CoinShop>("/api/v1/shop/coins"),
  buy: (packageId: number) =>
    request<CoinOrder>("/api/v1/shop/coins/orders", { method: "POST", json: { package_id: packageId }, timeoutMs: 30000 }),
  order: (publicId: string) => request<CoinOrder>(`/api/v1/shop/coins/orders/${encodeURIComponent(publicId)}`),
  packages: () => request<CoinPackage[]>("/api/v1/admin/shop/coin-packages"),
  createPackage: (json: CoinPackageInput & { code: string }) =>
    request<CoinPackage>("/api/v1/admin/shop/coin-packages", { method: "POST", json }),
  updatePackage: (id: number, json: Partial<CoinPackageInput>) =>
    request<CoinPackage>(`/api/v1/admin/shop/coin-packages/${id}`, { method: "PATCH", json }),
  orders: (params: { page: number; status?: CoinOrderStatus | "" }) =>
    request<Page<CoinOrderAdmin>>(`/api/v1/admin/shop/coin-orders${buildQuery({ ...params, size: 20 })}`),
};

/** "12 500 ₸": tenge with the same grouping as the rest of the site. */
export function tenge(value: number): string {
  return `${Math.round(value).toLocaleString("ru-RU")} ₸`;
}

/**
 * How much a package saves against the economy's base rate (1 coin = coin_rate_tenge ₸):
 * the share of extra coins for the same money, rounded down, 0 when there is no discount.
 */
export function bonusPercent(pkg: Pick<CoinPackage, "coins" | "price_tenge">, rate: number): number {
  if (!(rate > 0) || pkg.price_tenge <= 0) return 0;
  const base = pkg.price_tenge / rate;
  return Math.max(0, Math.floor(((pkg.coins - base) / base) * 100 + 1e-9));
}

export const ORDER_STATUS: Record<CoinOrderStatus, { label: string; tone: "success" | "warning" | "danger" }> = {
  pending: { label: "Ждёт оплаты", tone: "warning" },
  paid: { label: "Оплачен", tone: "success" },
  failed: { label: "Не оплачен", tone: "danger" },
};
