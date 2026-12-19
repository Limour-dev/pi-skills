/**
 * Hacker News API client — fetch top/front-page stories and article content.
 *
 * Zero-dependency, uses the built-in `fetch` (Node >= 22). All commands print
 * JSON to stdout.
 */

const API = "https://hacker-news.firebaseio.com/v0";

export interface Story {
  id: number;
  title: string;
  score: number;
  descendants: number; // comment count
  url?: string;
  by?: string;
  time?: number;
  type?: string;
  text?: string;
}

export interface RankedStory extends Story {
  rank: number;
}

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

async function hn(path: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) {
        const { status } = response;
        retryable = status === 408 || status === 429 || status >= 500;
        await response.body?.cancel();
        throw new Error(`HTTP ${status}`);
      }
      return await response.json();
    } catch (error) {
      if (!retryable || attempt >= MAX_RETRIES) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`HN API ${path} after ${attempt + 1} attempt(s): ${reason}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
    }
  }
}

/** Fetch a single item by id. */
export async function getItem(id: number): Promise<any> {
  return hn(`item/${id}.json`);
}

/** Fetch many items in parallel with a concurrency limit. */
export async function getItems(
  ids: number[],
  concurrency = 12
): Promise<any[]> {
  const out: any[] = new Array(ids.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= ids.length) return;
      try {
        const item = await getItem(ids[idx]);
        if (!item) throw new Error("no item returned");
        out[idx] = item;
      } catch (error) {
        out[idx] = null; // Keep the slot so later stories retain their HN ranks.
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`Skipping HN item ${ids[idx]} (rank ${idx + 1}): ${reason}`);
      }
    }
  });
  await Promise.all(workers);
  if (ids.length && out.every((item) => item === null)) {
    throw new Error(`All ${ids.length} HN items failed`);
  }
  return out;
}

/**
 * Fetch the top front-page stories (default 100), returned in HN's own
 * ranking order (not re-sorted by points).
 */
export async function topStories(limit = 100): Promise<RankedStory[]> {
  const ids: number[] = await hn("topstories.json");
  const slice = ids.slice(0, limit);
  const items = await getItems(slice);
  return items.flatMap((s, idx) => s?.type === "story" ? [{ ...s, rank: idx + 1 }] : []);
}

/**
 * Fetch many stories and sort them by score (descending). Useful for building
 * a "top by points" briefing.
 */
export async function topStoriesByScore(limit = 100): Promise<RankedStory[]> {
  const stories = await topStories(limit);
  return stories.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}