import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
const mock = `
  globalThis.fetch = async url => {
    const { pathname, searchParams } = new URL(url);
    const id = pathname.split('/').pop();
    if (id === '1') await new Promise(resolve => setTimeout(resolve, 20));
    if (id === '999') return new Response(null, { status: 503 });
    if (pathname.startsWith('/events/')) return Response.json({ id, title: 'Event ' + id, markets: [] });
    if (pathname.startsWith('/markets/')) return Response.json({
      id, outcomes: ['Yes', 'No'], clobTokenIds: [id + '0', id + '1']
    });
    if (pathname === '/v2/prices-history') return Response.json({ data: [{
      timestamp: 123, price: 0.4, resolution_seconds: searchParams.get('bucket_seconds')
    }] });
    return Response.json({ mid: 0.45, price: 0.5, spread: 0.01, minimum_tick_size: 0.01 });
  };
`;

function run(...args: string[]) {
  return spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mock)}`, cli, ...args,
  ], { encoding: "utf8" });
}

test("event preserves single output and applies --brief and --raw to ordered batches", () => {
  const single = run("event", "1", "--brief");
  assert.equal(single.status, 0);
  assert.deepEqual(JSON.parse(single.stdout), { id: "1", title: "Event 1" });
  const batch = run("event", "1", "2", "--brief", "--raw");
  assert.equal(batch.status, 0);
  assert.equal(batch.stdout, JSON.stringify([JSON.parse(single.stdout), { id: "2", title: "Event 2" }]) + "\n");
});

test("price shares outcome and field selection without projecting away errors", () => {
  const batch = run("price", "1", "999", "2", "--outcome", "No", "--fields", "tokenId,midpoint");
  assert.equal(batch.status, 1);
  const [first, error, last] = JSON.parse(batch.stdout);
  assert.deepEqual(first, { tokenId: "11", midpoint: 0.45 });
  assert.equal(error.ref, "999");
  assert.match(error.error, /503/);
  assert.deepEqual(last, { tokenId: "21", midpoint: 0.45 });
});

test("history forwards interval and bucket for every market", () => {
  const batch = run("history", "1", "2", "--interval", "1w", "--bucket", "3600", "--fields", "tokenId,interval,last");
  assert.equal(batch.status, 0);
  assert.deepEqual(JSON.parse(batch.stdout), ["10", "20"].map(tokenId => ({
    tokenId, interval: "1w", last: { timestamp: 123, price: 0.4, resolutionSeconds: 3600 },
  })));
});
