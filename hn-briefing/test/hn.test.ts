import assert from "node:assert/strict";
import test from "node:test";
import { getItem, topStories, topStoriesByScore } from "../src/hn.ts";

test("top retries only failed requests, retains original ranks and reports missing IDs", async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (line: string) => warnings.push(line));
  const calls = new Map<string, number>();
  const signals = new Set<AbortSignal>();
  t.mock.method(globalThis, "fetch", async (url: string, { signal }: RequestInit) => {
    assert.ok(signal instanceof AbortSignal);
    signals.add(signal);
    const path = url.split("/").pop()!;
    const count = (calls.get(path) ?? 0) + 1;
    calls.set(path, count);
    if (path === "topstories.json") return Response.json([10, 20, 30, 40, 50]);
    if (path === "10.json" && count === 1) throw new DOMException("timeout", "TimeoutError");
    if (path === "20.json") return Response.json({ id: 20, type: "job" });
    if (path === "30.json") return new Response(null, { status: 503 });
    return Response.json({ id: parseInt(path, 10), type: "story" });
  });
  const stories = await topStories(4);
  assert.deepEqual(stories.map(({ id, rank }) => [id, rank]), [[10, 1], [40, 4]]);
  assert.deepEqual(Object.fromEntries(calls), {
    "topstories.json": 1, "10.json": 2, "20.json": 1, "30.json": 3, "40.json": 1,
  });
  assert.equal(signals.size, 8);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /30.*rank 3.*503/);
});

test("score sorting preserves ranks across null items", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("topstories.json")) return Response.json([1, 2, 3]);
    if (url.endsWith("2.json")) return Response.json(null);
    const id = url.endsWith("1.json") ? 1 : 3;
    return Response.json({ type: "story", id, score: id });
  });
  assert.deepEqual((await topStoriesByScore()).map((s) => s.rank), [3, 1]);
  assert.equal(warn.mock.callCount(), 1);
});

test("permanent item errors and total outages remain errors", async (t) => {
  t.mock.method(console, "warn", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("topstories.json") ? Response.json([5]) : new Response(null, { status: 404 }),
  );
  await assert.rejects(getItem(5), /404/);
  await assert.rejects(topStories(), /All 1 HN items failed/);
  assert.equal(fetch.mock.callCount(), 3);
});
