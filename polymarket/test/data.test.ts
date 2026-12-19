import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  getActivity, getClosedPositions, getHolders, getLeaderboard, getPositions, getPriceHistory, getTrades,
} from "../src/data.ts";
import { ApiError, DATA, NotFoundError } from "../src/http.ts";

const user = "0x2c649b504168c5414277f23135fb9ce36df72099";
const market = "0xa467b14d51f01b957109d9cbb1d6c124fab2a089d52ed8f471d23c2812e743b7";
const token = "32338220190071351435772801779725302244575775216413325951443816017994629993401";
const common = {
  proxy_wallet: user, token_id: token, condition_id: market, outcome_index: 0,
  title: "Xi Jinping out before 2027?", slug: "xi-jinping-out-before-2027", outcome: "Yes",
};
const trade = { ...common, side: "BUY", timestamp: "1789795029", size: "3365.065935", price: 0.0907292772, transaction_hash: "0xabc" };
const position = {
  ...common, status: "OPEN", current_size: 685996.5037, total_size: 819350.7237, avg_price: 0.0795,
  entry_cost_usdc: 54543.9786, entry_fees_usdc: 907.86271, total_cost_usdc: 55451.84131,
  current_price: 0.0025, current_value: 1714.9912, realized_pnl: -14827.1223, unrealized_pnl: "-52828.9874",
  total_pnl: -67656.1097, percent_pnl: -96.8557, percent_realized_pnl: -97.3675, last_event_at: 1789794534,
};
const leader = { rank: 1, user_id: user, user_name: "rollsrolls", volume: 80820242.1362027, pnl: -0.003 };

function mockPage(t: TestContext, data: unknown[]) {
  const requests: { path: string; query: Record<string, string> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    assert.ok(init.signal);
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, DATA);
    requests.push({ path: pathname, query: Object.fromEntries(searchParams) });
    return Response.json({ data, pagination: { limit: 2, offset: 0, has_more: true, next_cursor: "opaque" } });
  });
  return requests;
}

test("trades sends v2 filters, preserves token precision, seconds and one-page semantics", async (t) => {
  const requests = mockPage(t, [trade]);
  assert.deepEqual(await getTrades({ user, market, side: "BUY", takerOnly: true, limit: 2 }), [{
    proxyWallet: user, asset: token, conditionId: market, timestamp: 1789795029, side: "BUY", size: 3365.065935,
    price: 0.0907292772, title: common.title, slug: common.slug, outcome: "Yes", transactionHash: "0xabc",
  }]);
  await getTrades();
  assert.deepEqual(requests, [
    { path: "/v2/trades", query: { user, condition: market, side: "BUY", taker_only: "true", limit: "2" } },
    { path: "/v2/trades", query: { taker_only: "false", limit: "20" } },
  ]);
});

test("positions keeps balances, costs, unrealized, realized and total PnL distinct", async (t) => {
  const requests = mockPage(t, [position]);
  const [p] = await getPositions({ user, market, sortBy: "CASHPNL", limit: 2 });
  assert.deepEqual(requests, [{ path: "/v2/positions", query: {
    user, condition: market, status: "OPEN", sort_by: "UNREALIZED_PNL", limit: "2",
  } }]);
  assert.equal(p.asset, token);
  assert.equal(p.size, position.current_size);
  assert.equal(p.totalBought, position.total_size);
  assert.equal(p.initialValue, position.entry_cost_usdc);
  assert.equal(p.currentValue, position.current_value);
  assert.equal(p.curPrice, position.current_price);
  assert.equal(p.avgPrice, position.avg_price);
  assert.equal(p.cashPnl, -52828.9874);
  assert.equal(p.unrealizedPnl, p.cashPnl);
  assert.equal(p.realizedPnl, -14827.1223);
  assert.equal(p.totalPnl, -67656.1097);
  assert.equal(p.percentPnl, -96.8557);
  assert.equal(p.percentRealizedPnl, -97.3675);
});

test("OPEN includes redeemable; narrower status and sort aliases are explicit", async (t) => {
  const requests = mockPage(t, [{ ...position, status: "REDEEMABLE", percent_pnl: null, realized_pnl: undefined }]);
  const [p] = await getPositions({ user, sortBy: "CURRENT" });
  assert.equal(p.percentPnl, null);
  assert.equal(p.realizedPnl, null);
  await getPositions({ user, redeemable: true, sortBy: "AVGPRICE" });
  assert.equal(requests[0].query.sort_by, "CURRENT_VALUE");
  assert.equal(requests[1].query.sort_by, "AVG_PRICE");
  assert.equal(requests[1].query.status, "REDEEMABLE");
  await assert.rejects(getPositions({ user, sortBy: "PERCENTPNL" }), /Unsupported.*--sort/);
  await assert.rejects(getClosedPositions({ user }), /Unexpected.*status/);
});

test("closed positions use the unified lifecycle and last event clock, not end date", async (t) => {
  const requests = mockPage(t, [{ ...position, status: "CLOSED", current_size: 0.0054, realized_pnl: "2549.8321" }]);
  const [p] = await getClosedPositions({ user });
  assert.deepEqual(requests, [{ path: "/v2/positions", query: { user, status: "CLOSED", limit: "50" } }]);
  assert.equal(p.timestamp, 1789794534);
  assert.equal(p.realizedPnl, 2549.8321);
  assert.equal(p.size, 0.0054);
});

test("holders preserve per-token grouping, real zeroes and outcome sentinel", async (t) => {
  const requests = mockPage(t, [{ token_id: token, holders: [{
    proxy_wallet: user, amount: 0, name: "", pseudonym: "Test", outcome_index: 999,
  }] }]);
  assert.deepEqual(await getHolders({ market, limit: 1 }), [{ token, holders: [{
    proxyWallet: user, amount: 0, name: "", pseudonym: "Test", outcomeIndex: 999,
  }] }]);
  assert.deepEqual(requests, [{ path: "/v2/holders", query: { condition: market, limit: "1" } }]);
});

test("activity maps cash, permits non-market events and opts into requested transfers", async (t) => {
  const requests = mockPage(t, [{ ...trade, type: "DEPOSIT", usdc_size: "1898.975793", token_id: "",
    side: "", condition_id: "", price: 0, outcome_index: 999 }]);
  const [a] = await getActivity({ user, type: "deposit, TRADE", limit: 2 });
  assert.equal(a.usdcSize, 1898.975793);
  assert.equal(a.price, 0);
  assert.equal(a.asset, "");
  assert.equal(a.transactionHash, "0xabc");
  assert.equal(a.timestamp, 1789795029);
  assert.deepEqual(requests, [{ path: "/v2/activity", query: {
    user, type: "DEPOSIT,TRADE", exclude_deposits_withdrawals: "false", limit: "2",
  } }]);
});

test("leaderboard uses user_id and volume; preserves CLI defaults and category", async (t) => {
  const requests = mockPage(t, [leader]);
  assert.deepEqual(await getLeaderboard({ period: "week", orderBy: "vol", category: "sports", limit: 2 }), [
    { proxyWallet: user, rank: 1, userName: "rollsrolls", vol: 80820242.1362027, pnl: -0.003 },
  ]);
  await getLeaderboard();
  assert.deepEqual(requests, [
    { path: "/v2/leaderboard", query: { time_period: "week", sort_by: "VOLUME", category: "sports", limit: "2" } },
    { path: "/v2/leaderboard", query: { time_period: "all", sort_by: "PNL", limit: "20" } },
  ]);
});

test("empty v2 arrays are legitimate, bad envelopes and nested rows are not", async (t) => {
  let body: unknown = { data: [] };
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  const reads = [() => getTrades(), () => getHolders({ market }), () => getPositions({ user }),
    () => getClosedPositions({ user }), () => getActivity({ user }), () => getLeaderboard(), () => getPriceHistory(token)];
  for (const read of reads) assert.deepEqual(await read(), []);
  for (body of [[], null, {}, { data: null }, { data: {} }, { data: [], error: "failed" }, { data: [null] }, { data: [{}] }]) {
    for (const read of reads) await assert.rejects(read(), /Data API/);
  }
  body = { data: [{ token_id: token, holders: {} }] };
  await assert.rejects(getHolders({ market }), /holders/);
});

test("invalid financial values, seconds and limits never become JSON null or default data", async (t) => {
  const data: unknown[] = [];
  mockPage(t, data);
  for (const price of [null, undefined, false, "", " ", "invalid", "1e999"]) {
    data[0] = { ...trade, price };
    await assert.rejects(getTrades(), /price/);
  }
  data[0] = { ...trade, timestamp: 1789795029000 };
  await assert.rejects(getTrades(), /timestamp/);
  data[0] = { ...position, unrealized_pnl: "NaN" };
  await assert.rejects(getPositions({ user }), /unrealized_pnl/);
  data[0] = { ...leader, volume: null };
  await assert.rejects(getLeaderboard(), /volume/);
  for (const limit of [-1, 1.5, NaN, 1001]) await assert.rejects(getTrades({ limit }), /--limit/);
});

test("HTTP errors retain real status and reason; only 404 is not found", async (t) => {
  let status = 0;
  t.mock.method(globalThis, "fetch", async () => new Response("upstream reason", { status }));
  for (status of [400, 410, 429, 500, 503]) {
    await assert.rejects(getTrades(), (e) => e instanceof ApiError && e.status === status && e.message.includes("upstream reason"));
  }
  status = 404;
  await assert.rejects(getTrades(), NotFoundError);
  status = 200;
  await assert.rejects(getTrades(), /not JSON/);
});

test("CLI projects normalized fields, keeps count and rejects missing filters", () => {
  const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
  const mock = `globalThis.fetch = async () => Response.json({data:[${JSON.stringify(leader)}]})`;
  const run = (...args: string[]) => execFileSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mock)}`, cli, ...args,
  ], { encoding: "utf8", stdio: "pipe" });
  assert.equal(run("leaderboard", "--fields", "rank,proxyWallet", "--raw"),
    JSON.stringify({ count: 1, leaderboard: [{ rank: 1, proxyWallet: user }] }) + "\n");
  assert.equal(JSON.parse(run("leaderboard", "--brief")).leaderboard[0].vol, leader.volume);
  assert.throws(() => run("trades", "--user"), /value for --user/);
  assert.throws(() => run("trades", "--limit", "NaN"), /--limit must/);
});
