import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getPriceSummary } from "../src/clob.ts";

function search(response: unknown, ...args: string[]) {
  const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
  const mock = `globalThis.fetch = async () => Response.json(${JSON.stringify(response)})`;
  return JSON.parse(execFileSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mock)}`, cli, "search", "bitcoin", ...args,
  ], { encoding: "utf8" }));
}

test("search projects each result list without requiring or inventing count", () => {
  const result = {
    events: [{ id: "1", title: "Bitcoin", slug: "bitcoin", markets: [] }],
    tags: [{ id: "2", label: "BTC" }],
    profiles: [],
  };
  assert.deepEqual(search(result, "--fields", "id,title"), {
    events: [{ id: "1", title: "Bitcoin" }], tags: [{ id: "2" }], profiles: [],
  });
  const brief = search(result, "--brief");
  assert.equal(brief.events[0].slug, "bitcoin");
  assert.ok(!("markets" in brief.events[0]));
  assert.deepEqual(search({}, "--brief"), { events: [] });
});

test("price distinguishes explicit null from request or schema failures", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    switch (pathname) {
      case "/price":
        if (searchParams.get("side") === "BUY") throw new Error("timeout");
        return Response.json({ price: null });
      case "/midpoint": return Response.json({ mid: "0.45" });
      case "/spread": return Response.json({ spread: "invalid" });
      case "/last-trade-price": return new Response("unavailable", { status: 503 });
      case "/tick-size": return Response.json({ minimum_tick_size: 0.01 });
    }
  });
  const { errors, ...summary } = await getPriceSummary("42");
  assert.deepEqual(summary, {
    tokenId: "42", bestBid: null, bestAsk: null, midpoint: 0.45, spread: null,
    lastTradePrice: null, lastTradeSide: null, tickSize: 0.01,
  });
  assert.deepEqual(Object.keys(errors).sort(), ["/last-trade-price", "/price?side=BUY", "/spread"]);
  assert.match(errors["/price?side=BUY"], /timeout/);
  assert.match(errors["/last-trade-price"], /503/);
  assert.match(errors["/spread"], /invalid/);
});
