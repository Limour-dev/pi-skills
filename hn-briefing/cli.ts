#!/usr/bin/env node
/**
 * hn-briefing CLI
 *
 *   hn-briefing top [N]          # top N front-page stories (HN ranking, default 100)
 *   hn-briefing top --by-score   # same, but sorted by points descending
 *   hn-briefing item <id>        # fetch a single story by id
 *   hn-briefing content <url...> # extract readable text from one or more URLs
 *
 * All commands print JSON to stdout.
 */
import { Readable } from "node:stream";
import { topStories, topStoriesByScore, getItem } from "./src/hn.ts";
import { extractReadable } from "./src/content.ts";

const args = process.argv.slice(2);

function usageAndExit(code = 1): never {
  const print = code === 0 ? console.log : console.error;
  print(
    [
      "usage:",
      "  hn-briefing top [N]                top N front-page stories (HN ranking, default 100)",
      "  hn-briefing top --by-score [N]      same, sorted by points descending",
      "  hn-briefing item <id>               fetch a single story by id",
      "  hn-briefing content <url...>        extract readable text (multiple URLs: ordered JSON array)",
    ].join("\n")
  );
  process.exit(code);
}

async function main() {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "help":
    case "-h":
    case "--help":
      return usageAndExit(0);
    case "top": {
      const byScore = rest.includes("--by-score");
      const nArg = rest.find((a) => !a.startsWith("--"));
      const n = nArg ? parseInt(nArg, 10) : 100;
      const stories = byScore ? await topStoriesByScore(n) : await topStories(n);
      console.log(JSON.stringify(stories, null, 2));
      break;
    }
    case "item": {
      const id = parseInt(rest[0] ?? "", 10);
      if (!id) return usageAndExit();
      console.log(JSON.stringify(await getItem(id), null, 2));
      break;
    }
    case "content": {
      if (!rest.length || rest.some((url) => !url)) return usageAndExit();
      if (rest.length === 1) {
        console.log(JSON.stringify(await extractReadable(rest[0]), null, 2));
        break;
      }
      const articles = await Readable.from(rest).map(async (url: string) => {
        try {
          return await extractReadable(url);
        } catch (e) {
          process.exitCode = 1;
          return { url, error: e instanceof Error ? e.message : String(e) };
        }
      }, { concurrency: 6 }).toArray();
      console.log(JSON.stringify(articles, null, 2));
      break;
    }
    default:
      return usageAndExit();
  }
}

main().catch((e) => {
  console.error(`error: ${e?.message ?? e}`);
  process.exit(1);
});