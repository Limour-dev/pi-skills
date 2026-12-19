import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));

function content(...urls: string[]) {
  const mock = `
    let active = 0, peak = 0;
    globalThis.fetch = async (url) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, url.endsWith('/0') ? 30 : 5));
      active--;
      if (url.endsWith('/404')) return new Response(null, { status: 404 });
      return new Response('<p>' + url + '</p>');
    };
    process.on('exit', () => console.error('peak=' + peak));
  `;
  return spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mock)}`, cli, "content", ...urls,
  ], { encoding: "utf8" });
}

test("content keeps single-object output and fetches batches concurrently in input order", () => {
  const urls = Array.from({ length: 12 }, (_, i) => `https://example.com/${i}`);
  const single = content(urls[0]);
  assert.equal(single.status, 0);
  assert.deepEqual(JSON.parse(single.stdout), { url: urls[0], text: urls[0], truncated: false });
  const batch = content(...urls);
  assert.equal(batch.status, 0);
  assert.match(batch.stderr, /peak=6\b/);
  assert.deepEqual(JSON.parse(batch.stdout), urls.map(url => ({ url, text: url, truncated: false })));
});

test("content keeps a failed URL in its slot without losing other articles", () => {
  const url = "https://example.com/404";
  const batch = content(url, "https://example.com/1");
  assert.equal(batch.status, 1);
  const [error, article] = JSON.parse(batch.stdout);
  assert.equal(error.url, url);
  assert.match(error.error, /HTTP 404/);
  assert.equal(article.text, "https://example.com/1");
});
