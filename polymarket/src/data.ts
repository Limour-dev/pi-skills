/** Public Data API v2. `user` is a profile wallet, not the signing EOA. */
import { DATA, getJson, qs } from "./http.ts";

type Row = Record<string, unknown>;

function object(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rows(value: unknown, field: string): Row[] {
  if (!Array.isArray(value) || !value.every(object)) {
    throw new Error(`Invalid Data API ${field}: expected an array of objects`);
  }
  return value;
}

/** One page, as in the original CLI. The cursor is not an offset or a total count. */
async function page(path: string, params: Parameters<typeof qs>[0]): Promise<Row[]> {
  const { limit } = params;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > 1000)) {
    throw new Error("Data API --limit must be an integer from 0 to 1000");
  }
  const raw = await getJson(`${DATA}/v2/${path}` + qs(params));
  if (!object(raw) || raw.error != null) {
    throw new Error(`Invalid Data API /v2/${path} response: ${object(raw) ? raw.error : "expected an envelope"}`);
  }
  return rows(raw.data, `/v2/${path} data`);
}

function text(r: Row, key: string, allowEmpty = false): string {
  const value = r[key];
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) {
    throw new Error(`Invalid Data API ${key}: expected a string`);
  }
  return value;
}

function numeric(r: Row, key: string): number {
  const value = r[key];
  const n = typeof value === "string" && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`Invalid Data API ${key}: expected a finite number`);
  return n;
}

// Missing economics are unavailable, not zero. Malformed numbers remain errors.
function optionalNumber(r: Row, key: string): number | null {
  return r[key] == null ? null : numeric(r, key);
}

function integer(r: Row, key: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = numeric(r, key);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`Invalid Data API ${key}: ${n}`);
  return n;
}

function seconds(r: Row, key = "timestamp"): number {
  // Already Unix seconds. Reject millisecond timestamps rather than guessing units.
  return integer(r, key, key === "timestamp" ? 1 : 0, 253402300799);
}

export type PricePoint = { timestamp: number; price: number; resolutionSeconds: number | null };

export async function getPriceHistory(
  tokenId: string,
  opts: { interval?: string; bucketSeconds?: number; startTs?: number; endTs?: number; asOf?: number } = {},
): Promise<PricePoint[]> {
  const data = await page("prices-history", {
    token_id: tokenId, interval: opts.interval, bucket_seconds: opts.bucketSeconds,
    start: opts.startTs, end: opts.endTs, as_of: opts.asOf,
  });
  return data.map((r) => ({
    timestamp: seconds(r), price: numeric(r, "price"),
    resolutionSeconds: r.resolution_seconds == null ? null : integer(r, "resolution_seconds"),
  }));
}

/** Non-trade activity (e.g. YIELD) may have no market, token or side. */
function feedRow(r: Row, trade: boolean) {
  const side = text(r, "side", !trade);
  if (trade && side !== "BUY" && side !== "SELL") throw new Error(`Invalid Data API trade side: ${side}`);
  return {
    proxyWallet: text(r, "proxy_wallet"),
    side,
    asset: text(r, "token_id", !trade),
    conditionId: text(r, "condition_id", !trade),
    size: numeric(r, "size"),
    price: numeric(r, "price"),
    timestamp: seconds(r),
    title: text(r, "title", true),
    slug: text(r, "slug", true),
    outcome: text(r, "outcome", true),
    transactionHash: text(r, "transaction_hash", true),
  };
}

export type Trade = ReturnType<typeof feedRow>;

export async function getTrades(opts: {
  limit?: number;
  market?: string;
  user?: string;
  takerOnly?: boolean;
  side?: "BUY" | "SELL";
} = {}): Promise<Trade[]> {
  const data = await page("trades", {
    limit: opts.limit ?? 20, condition: opts.market, user: opts.user,
    taker_only: opts.takerOnly ?? false, side: opts.side,
  });
  return data.map((r) => feedRow(r, true));
}

const POSITION_SORTS = ["CURRENT_VALUE", "PRICE", "AVG_PRICE", "TOKENS", "UNREALIZED_PNL", "REALIZED_PNL", "TOTAL_PNL", "TIMESTAMP"];

function positionSort(sort: string): string {
  const key = sort.toUpperCase().replaceAll("_", "");
  if (key === "CURRENT") return "CURRENT_VALUE";
  if (key === "CASHPNL") return "UNREALIZED_PNL";
  const match = POSITION_SORTS.find((field) => field.replaceAll("_", "") === key);
  if (!match) throw new Error(`Unsupported Data API v2 --sort "${sort}". Supported: ${POSITION_SORTS.join(", ")}`);
  return match;
}

function position(r: Row, requested: "OPEN" | "REDEEMABLE" | "CLOSED") {
  const status = text(r, "status");
  if (status !== requested && !(requested === "OPEN" && status === "REDEEMABLE")) {
    throw new Error(`Unexpected Data API position status ${status} for ${requested}`);
  }
  const lastEventAt = r.last_event_at == null ? null : seconds(r, "last_event_at");
  const unrealizedPnl = optionalNumber(r, "unrealized_pnl");
  return {
    proxyWallet: text(r, "proxy_wallet"),
    asset: text(r, "token_id"),
    conditionId: text(r, "condition_id"),
    size: numeric(r, "current_size"),
    avgPrice: optionalNumber(r, "avg_price"),
    initialValue: optionalNumber(r, "entry_cost_usdc"),
    entryFeesUsdc: optionalNumber(r, "entry_fees_usdc"),
    totalCostUsdc: optionalNumber(r, "total_cost_usdc"),
    curPrice: optionalNumber(r, "current_price"),
    currentValue: optionalNumber(r, "current_value"),
    totalBought: optionalNumber(r, "total_size"),
    cashPnl: unrealizedPnl,
    unrealizedPnl,
    realizedPnl: optionalNumber(r, "realized_pnl"),
    totalPnl: optionalNumber(r, "total_pnl"),
    percentPnl: optionalNumber(r, "percent_pnl"),
    percentRealizedPnl: optionalNumber(r, "percent_realized_pnl"),
    status,
    redeemable: r.redeemable, mergeable: r.mergeable, negativeRisk: r.negative_risk,
    title: text(r, "title", true), slug: r.slug, icon: r.icon,
    eventId: r.event_id, eventSlug: r.event_slug,
    outcome: text(r, "outcome", true), outcomeIndex: integer(r, "outcome_index"),
    oppositeOutcome: r.opposite_outcome, oppositeAsset: r.opposite_token_id,
    endDate: r.end_date,
    lastEventAt,
    ...(status === "CLOSED" ? { timestamp: lastEventAt } : {}),
  };
}

export type Position = ReturnType<typeof position>;

export async function getPositions(opts: {
  user: string;
  limit?: number;
  market?: string;
  sortBy?: string;
  redeemable?: boolean;
}): Promise<Position[]> {
  const status = opts.redeemable ? "REDEEMABLE" : "OPEN";
  const data = await page("positions", {
    user: opts.user, limit: opts.limit ?? 50, condition: opts.market,
    status,
    sort_by: opts.sortBy === undefined ? undefined : positionSort(opts.sortBy),
  });
  return data.map((r) => position(r, status));
}

export async function getClosedPositions(opts: { user: string; limit?: number }): Promise<Position[]> {
  const data = await page("positions", { user: opts.user, limit: opts.limit ?? 50, status: "CLOSED" });
  return data.map((r) => position(r, "CLOSED"));
}

export type HolderGroup = {
  token: string;
  holders: { proxyWallet: string; name: string; pseudonym: string; amount: number; outcomeIndex: number }[];
};

/** `market` is a condition id. The limit is per outcome token, not per market. */
export async function getHolders(opts: { market: string; limit?: number }): Promise<HolderGroup[]> {
  const data = await page("holders", { condition: opts.market, limit: opts.limit ?? 20 });
  return data.map((r) => ({
    token: text(r, "token_id"),
    holders: rows(r.holders, "holders").map((h) => ({
      proxyWallet: text(h, "proxy_wallet"),
      name: text(h, "name", true),
      pseudonym: text(h, "pseudonym", true),
      amount: numeric(h, "amount"),
      outcomeIndex: integer(h, "outcome_index"),
    })),
  }));
}

export async function getActivity(opts: { user: string; limit?: number; type?: string }): Promise<Row[]> {
  const types = opts.type?.toUpperCase().split(",").map((s) => s.trim());
  if (types?.includes("")) throw new Error("Expected a non-empty activity --type");
  const data = await page("activity", {
    user: opts.user, limit: opts.limit ?? 50, type: types?.join(","),
    // Without this opt-in even an explicit DEPOSIT/WITHDRAWAL query returns [].
    exclude_deposits_withdrawals: types?.some((t) => t === "DEPOSIT" || t === "WITHDRAWAL") ? false : undefined,
  });
  return data.map((r) => {
    const type = text(r, "type");
    return {
      ...feedRow(r, type === "TRADE"), type, usdcSize: numeric(r, "usdc_size"),
      outcomeIndex: integer(r, "outcome_index"), eventSlug: r.event_slug, icon: r.icon,
      name: r.name, pseudonym: r.pseudonym, bio: r.bio, profileImage: r.profile_image,
      profileImageOptimized: r.profile_image_optimized, isCombo: r.is_combo,
    };
  });
}

export type LeaderboardRow = {
  rank: number;
  proxyWallet: string;
  userName: string;
  vol: number;
  pnl: number;
};

export async function getLeaderboard(opts: {
  period?: "day" | "week" | "month" | "all";
  limit?: number;
  orderBy?: "pnl" | "vol";
  category?: string;
} = {}): Promise<LeaderboardRow[]> {
  const order = opts.orderBy?.toLowerCase() ?? "pnl";
  if (order !== "pnl" && order !== "vol") throw new Error("Expected --order pnl|vol");
  const data = await page("leaderboard", {
    time_period: opts.period?.toLowerCase() ?? "all", limit: opts.limit ?? 20,
    sort_by: order === "vol" ? "VOLUME" : "PNL", category: opts.category,
  });
  return data.map((r) => ({
    rank: integer(r, "rank", 1),
    proxyWallet: text(r, "user_id"),
    userName: text(r, "user_name", true),
    vol: numeric(r, "volume"),
    pnl: numeric(r, "pnl"),
  }));
}
