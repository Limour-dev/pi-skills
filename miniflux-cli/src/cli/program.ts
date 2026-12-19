/**
 * CLI command definitions and argument parsing. No external dependencies:
 * arguments are parsed by hand so the CLI can run with plain `node` (type
 * stripping) from any directory, with no build step and no npm install.
 * The client factory is injected so tests can supply a mock-backed client.
 */
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import type { MinifluxClient } from "../api/client.ts";
import type { EntryFilters, EntryListResponse, EntryStatus } from "../api/types.ts";
import type { MinifluxEntry } from "../api/types.ts";
import { ENTRY_ORDER_FIELDS, ENTRY_STATUSES, SORT_DIRECTIONS } from "../api/types.ts";
import {
  compactEntries,
  parseFieldsOption,
  printJson,
  printText,
  sanitizeZeroDates,
  selectEntryFields,
} from "./output.ts";
import {
  CliUsageError,
  parseBoolOption,
  parseId,
  parseIntOption,
  parseTimeOption,
  splitList,
} from "./parsers.ts";

export const CLI_VERSION = "1.0.0";

type ClientFactory = () => MinifluxClient;

export interface CliProgram {
  /** Parse argv (without node/script) and run the matching command. */
  parseAsync(argv: string[]): Promise<void>;
}

export function createProgram(makeClient: ClientFactory): CliProgram {
  return { parseAsync: (argv) => run(makeClient, argv) };
}

/** Split argv into ordered positional args and `--flag value` pairs. */
function parseArgs(
  argv: string[],
): { positionals: string[]; flags: Record<string, string> } {
  const positionals: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      flags.help = "true";
    } else if (a === "--version" || a === "-V") {
      flags.version = "true";
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const name = a.slice(2);
        const next = argv[i + 1];
        // Boolean output switches must not consume the next entry ID.
        if (positionals[0] === "entry" && (name === "compact" || name === "plain-text")) {
          flags[name] = "true";
        } else if (next !== undefined && !next.startsWith("--")) {
          flags[name] = next;
          i++;
        } else {
          flags[name] = "true";
        }
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

async function run(makeClient: ClientFactory, argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv);

  if (flags.help && positionals.length === 0) {
    printText(help());
    return;
  }
  if (flags.version && positionals.length === 0) {
    printText(`miniflux ${CLI_VERSION}`);
    return;
  }

  const command = positionals.shift();
  if (!command) {
    throw new CliUsageError(`missing command\n\n${help()}`);
  }

  const client = makeClient();

  switch (command) {
    // ---------- Read commands ----------

    case "healthcheck": {
      await client.healthcheck();
      printText("Miniflux instance is healthy");
      return;
    }

    case "me": {
      printJson(await client.getMe());
      return;
    }

    case "user-by-id": {
      printJson(await client.getUserById(parseId(requirePos(command, positionals, 0))));
      return;
    }

    case "user-by-name": {
      printJson(await client.getUserByName(requirePos(command, positionals, 0)));
      return;
    }

    case "feeds": {
      printJson(await client.getFeeds());
      return;
    }

    case "feed": {
      printJson(await client.getFeed(parseId(requirePos(command, positionals, 0))));
      return;
    }

    case "feed-icon": {
      printJson(await client.getFeedIcon(parseId(requirePos(command, positionals, 0))));
      return;
    }

    case "discover": {
      printJson(await client.discover(requirePos(command, positionals, 0)));
      return;
    }

    case "categories": {
      printJson(await client.getCategories());
      return;
    }

    case "entries": {
      await printEntryList(client, filtersFromFlags(command, flags), { all: flags.all === "true", ...entryOutputFlags(flags) });
      return;
    }

    case "search": {
      const query = requirePos(command, positionals, 0);
      await printEntryList(client, { ...filtersFromFlags(command, flags), search: query }, { all: flags.all === "true", ...entryOutputFlags(flags) });
      return;
    }

    case "entry": {
      requirePos(command, positionals, 0);
      const ids = positionals.map(parseId); // Validate the whole batch before any requests.
      const opts = entryOutputFlags(flags);
      const load = async (id: number) => projectEntries(await client.getEntry(id), opts);
      if (ids.length === 1) {
        printJson(await load(ids[0]));
        return;
      }
      const entries = await Readable.from(ids).map(async (id: number) => {
        try {
          return await load(id);
        } catch (e) {
          process.exitCode = 1;
          return { id, error: e instanceof Error ? e.message : String(e) };
        }
      }, { concurrency: 6 }).toArray();
      printJson(entries);
      return;
    }

    case "feed-entries": {
      const feedId = FlagValue(flags, "feed-id");
      if (feedId === undefined) {
        throw new CliUsageError("feed-entries requires --feed-id <id>");
      }
      if (positionals.length > 0) {
        throw new CliUsageError(`feed-entries does not take positional arguments`);
      }
      await printEntryList(client, { ...filtersFromFlags(command, flags), feedId: parseId(feedId) }, { all: flags.all === "true", ...entryOutputFlags(flags) });
      return;
    }

    case "export-opml": {
      printText(await client.exportOpml());
      return;
    }

    // ---------- Write commands ----------

    case "import-opml": {
      const arg = requirePos(command, positionals, 0);
      printText(await importOpmlFromArg(client, arg));
      return;
    }

    case "create-category": {
      const title = requirePos(command, positionals, 0);
      printJson(await client.createCategory(title));
      return;
    }

    case "update-category": {
      const id = parseId(requirePos(command, positionals, 0));
      const title = requirePos(command, positionals, 1);
      printJson(await client.updateCategory(id, title));
      return;
    }

    case "delete-category": {
      await client.deleteCategory(parseId(requirePos(command, positionals, 0)));
      printText("Category deleted successfully");
      return;
    }

    case "create-feed": {
      const feedUrl = requirePos(command, positionals, 0);
      const categoryId = parseId(requirePos(command, positionals, 1));
      printJson(await client.createFeed(feedUrl, categoryId));
      return;
    }

    case "update-feed": {
      const id = parseId(requirePos(command, positionals, 0));
      printJson(
        await client.updateFeed(id, {
          title: FlagValue(flags, "title"),
          categoryId:
            FlagValue(flags, "category-id") !== undefined
              ? parseIntOption(FlagValue(flags, "category-id")!)
              : undefined,
          feedUrl: FlagValue(flags, "feed-url"),
          siteUrl: FlagValue(flags, "site-url"),
          userAgent: FlagValue(flags, "user-agent"),
        }),
      );
      return;
    }

    case "delete-feed": {
      await client.deleteFeed(parseId(requirePos(command, positionals, 0)));
      printText("Feed deleted successfully");
      return;
    }

    case "refresh-feed": {
      await client.refreshFeed(parseId(requirePos(command, positionals, 0)));
      printText("Feed refreshed successfully");
      return;
    }

    case "mark": {
      const statusRaw = FlagValue(flags, "status");
      if (statusRaw === undefined) {
        throw new CliUsageError(`mark requires --status <status> (one of ${ENTRY_STATUSES.join(", ")})`);
      }
      if (!isEntryStatus(statusRaw)) {
        throw new CliUsageError(
          `invalid --status "${statusRaw}" (expected one of ${ENTRY_STATUSES.join(", ")})`,
        );
      }

      const all = flags.all === "true";
      const dryRun = flags["dry-run"] === "true";

      if (all) {
        // Bulk mode: fetch matching entries and mark them all to `status`.
        const from = FlagValue(flags, "from") ?? "unread";
        if (!isEntryStatus(from)) {
          throw new CliUsageError(`invalid --from "${from}" (expected one of ${ENTRY_STATUSES.join(", ")})`);
        }
        const filters: EntryFilters = { status: from };
        if (flags.search !== undefined) filters.search = flags.search;
        if (flags["feed-id"] !== undefined) filters.feedId = parseIntOption(flags["feed-id"]);
        const ids = await collectEntryIds(client, filters);
        if (ids.length === 0) {
          printText(`No ${from} entries matched; nothing to mark.`);
          return;
        }
        if (dryRun) {
          printText(`[dry-run] Would mark ${ids.length} ${from} entr${ids.length === 1 ? "y" : "ies"} as ${statusRaw}.`);
          return;
        }
        if (flags.yes !== "true" && ids.length > BULK_CONFIRM_THRESHOLD) {
          throw new CliUsageError(
            `Marking ${ids.length} entries affects a large batch. Re-run with --yes to confirm, or --dry-run to preview.`
          );
        }
        await client.updateEntryStatus(ids, statusRaw);
        printText(`Marked ${ids.length} ${from} entr${ids.length === 1 ? "y" : "ies"} as ${statusRaw}.`);
        return;
      }

      if (positionals.length === 0) {
        throw new CliUsageError("mark requires at least one <entry-id> (or --all for bulk)");
      }
      const ids = positionals.map((p) => parseId(p));
      if (dryRun) {
        printText(`[dry-run] Would mark ${ids.length} entr${ids.length === 1 ? "y" : "ies"} as ${statusRaw}.`);
        return;
      }
      await client.updateEntryStatus(ids, statusRaw);
      printText(`Marked ${ids.length} entr${ids.length === 1 ? "y" : "ies"} as ${statusRaw}.`);
      return;
    }

    case "bookmark": {
      await client.toggleBookmark(parseId(requirePos(command, positionals, 0)));
      printText("Bookmark toggled successfully");
      return;
    }

    default:
      throw new CliUsageError(`unknown command "${command}"${suggestCommand(command)}

${help()}`);
  }
}

/** Return the positional argument at `index` or throw a clean usage error. */
function requirePos(command: string, positionals: string[], index: number): string {
  const v = positionals[index];
  if (v === undefined) {
    throw new CliUsageError(`"${command}" is missing required argument #${index + 1}`);
  }
  return v;
}

function FlagValue(flags: Record<string, string>, name: string): string | undefined {
  return flags[name];
}

function isEntryStatus(v: string): v is EntryStatus {
  return (ENTRY_STATUSES as readonly string[]).includes(v);
}

/** Threshold above which a bulk --all mark requires an explicit --yes. */
const BULK_CONFIRM_THRESHOLD = 100;

/**
 * Suggest a similarly-named command when the user types an unknown one
 * (suggestion #8). Uses simple Levenshtein distance capped at a small
 * threshold so it only fires for close typos.
 */
function suggestCommand(unknown: string): string {
  const known = [
    "healthcheck", "me", "user-by-id", "user-by-name", "feeds", "feed",
    "feed-icon", "discover", "categories", "entries", "search", "entry",
    "feed-entries", "export-opml", "import-opml", "create-category",
    "update-category", "delete-category", "create-feed", "update-feed",
    "delete-feed", "refresh-feed", "mark", "bookmark",
  ];
  let best = "";
  let bestDist = 4;
  for (const k of known) {
    const d = levenshtein(unknown.toLowerCase(), k);
    if (d < bestDist) {
      bestDist = d;
      best = k;
    }
  }
  return best ? ` (did you mean "${best}"?)` : "";
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[m][n];
}

type EntryOutput = { fields?: Set<string>; compact?: boolean; plainText?: boolean };

function entryOutputFlags(flags: Record<string, string>): EntryOutput {
  const fields = parseFieldsOption(flags.fields);
  const compact = flags.compact === "true";
  return { fields, compact, plainText: flags["plain-text"] === "true" };
}

function projectEntries(data: unknown, { fields, compact, plainText }: EntryOutput): unknown {
  // Explicit fields replace the compact preset; never project an already trimmed entry.
  if (compact && !fields) return compactEntries(data, { plainText });
  if (fields || plainText) return selectEntryFields(data, fields, plainText);
  return data;
}

/**
 * Fetch and print an entry list, handling --all auto-pagination, field
 * selection, compact output and zero-date sanitization.
 */
async function printEntryList(
  client: MinifluxClient,
  filters: EntryFilters,
  opts: EntryOutput & { all?: boolean } = {},
): Promise<void> {
  const data = opts.all ? await fetchAllEntries(client, filters) : await fetchOnePage(client, filters);
  printJson(projectEntries(sanitizeZeroDates(data), opts));
}

/** Fetch a single page of entries (entries or feed-entries). */
async function fetchOnePage(
  client: MinifluxClient,
  filters: EntryFilters,
): Promise<EntryListResponse> {
  const { feedId, ...query } = filters;
  if (feedId !== undefined) return client.getFeedEntries(feedId, query);
  return client.getEntries(query);
}

/** Never print or bulk-mark an incomplete --all result. A server may cap the page size. */
async function fetchAllEntries(client: MinifluxClient, filters: EntryFilters): Promise<EntryListResponse> {
  const limit = filters.limit ?? 100;
  if (limit <= 0) throw new CliUsageError("--all requires a positive --limit");
  const order = filters.order ?? "id";
  const entries = new Map<number, MinifluxEntry>();
  let total: number | undefined;
  let offset = 0;
  for (;;) {
    const page = await fetchOnePage(client, { ...filters, order, offset, limit });
    if (!Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.entries)) {
      throw new Error(`Invalid --all page at offset ${offset}: expected total and entries`);
    }
    total ??= page.total;
    if (page.total !== total) {
      throw new Error(`--all total changed from ${total} to ${page.total} at offset ${offset}; retry the query`);
    }
    const before = entries.size;
    for (const entry of page.entries) {
      if (!Number.isSafeInteger(entry?.id) || entry.id <= 0) {
        throw new Error(`Invalid --all entry ID at offset ${offset}`);
      }
      entries.set(entry.id, entry);
    }
    offset += page.entries.length;
    if (entries.size === total) return { total, entries: [...entries.values()] };
    if (entries.size === before || offset >= total) {
      throw new Error(
        `Incomplete --all pagination: expected ${total} entries, got ${entries.size} unique IDs ` +
        `from ${offset} rows (duplicate or missing entries); retry the query`,
      );
    }
  }
}

/** Collect the `id`s of every entry matching `filters` (used by mark --all). */
async function collectEntryIds(client: MinifluxClient, filters: EntryFilters): Promise<number[]> {
  const page = await fetchAllEntries(client, { ...filters, limit: 500 });
  return page.entries.map((e) => e.id);
}

/** Resolve the import-opml argument: inline XML, @file, or '-' for stdin. */
async function importOpmlFromArg(client: MinifluxClient, arg: string): Promise<string> {
  let opml = arg;
  if (arg === "-") {
    opml = readFileSync(0, "utf8");
  } else if (arg.startsWith("@")) {
    opml = readFileSync(arg.slice(1), "utf8");
  }
  await client.importOpml(opml);
  return "OPML imported successfully";
}

function filtersFromFlags(command: string, flags: Record<string, string>): EntryFilters {
  const f: EntryFilters = {};
  if (flags.status !== undefined) {
    f.status = parseStatusList(flags.status);
  }
  if (flags.offset !== undefined) f.offset = parseIntOption(flags.offset);
  if (flags.limit !== undefined) f.limit = parseIntOption(flags.limit);
  if (flags.order !== undefined) {
    if (!(ENTRY_ORDER_FIELDS as readonly string[]).includes(flags.order)) {
      throw new CliUsageError(
        `invalid --order "${flags.order}" (expected one of ${ENTRY_ORDER_FIELDS.join(", ")})`,
      );
    }
    f.order = flags.order as EntryFilters["order"];
  }
  if (flags.direction !== undefined) {
    if (!(SORT_DIRECTIONS as readonly string[]).includes(flags.direction)) {
      throw new CliUsageError(
        `invalid --direction "${flags.direction}" (expected one of ${SORT_DIRECTIONS.join(", ")})`,
      );
    }
    f.direction = flags.direction as EntryFilters["direction"];
  }
  if (flags.before !== undefined) f.before = parseTimeOption(flags.before);
  if (flags.after !== undefined) f.after = parseTimeOption(flags.after);
  if (flags["before-entry-id"] !== undefined) f.beforeEntryId = parseIntOption(flags["before-entry-id"]);
  if (flags["after-entry-id"] !== undefined) f.afterEntryId = parseIntOption(flags["after-entry-id"]);
  if (flags.starred !== undefined) f.starred = parseBoolOption(flags.starred);

  return f;
}

/**
 * Parse a --status value into a single status or a list (comma-separated).
 * A single status is returned as a plain string for backward compatibility.
 */
function parseStatusList(value: string): EntryFilters["status"] {
  const parts = splitList(value);
  if (parts.length === 0) {
    throw new CliUsageError(`invalid --status "${value}" (expected one of ${ENTRY_STATUSES.join(", ")})`);
  }
  for (const p of parts) {
    if (!isEntryStatus(p)) {
      throw new CliUsageError(
        `invalid --status "${p}" (expected one of ${ENTRY_STATUSES.join(", ")})`,
      );
    }
  }
  return parts.length === 1 ? (parts[0] as EntryStatus) : (parts as EntryStatus[]);
}

function help(): string {
  return `Usage:
  miniflux <command> [args]

Read commands:
  healthcheck                          Check if the Miniflux instance is reachable
  me                                   Get the currently authenticated user
  user-by-id <id>                      Get a user by numeric ID
  user-by-name <username>              Get a user by username
  feeds                                List all subscribed feeds
  feed <id>                            Get a single feed by ID
  feed-icon <id>                       Get the favicon/icon for a feed by ID
  discover <url>                       Discover RSS/Atom feeds available at a URL
  categories                           List all feed categories
  entries [filters]                    List/filter entries
  search <keyword> [filters]           Full-text search over entries
  entry <id...>                        Get entries by ID (multiple IDs: ordered array)
  feed-entries --feed-id <id> [filters]  Get entries for a specific feed
  export-opml                          Export all feeds as OPML XML

Write commands:
  import-opml <opml|@file|->           Import feeds from an OPML XML string or file
  create-category <title>              Create a new feed category
  update-category <id> <title>         Rename a category
  delete-category <id>                 Delete a category (feeds move to default)
  create-feed <feed-url> <category-id> Subscribe to a feed by URL
  update-feed <id> [--title <t>] [--category-id <n>] [--feed-url <u>] [--site-url <u>] [--user-agent <ua>]
  delete-feed <id>                     Unsubscribe from a feed by ID
  refresh-feed <id>                    Trigger a synchronous refresh of a feed
  mark <entry-ids...> --status <s>     Mark entries read/unread/removed
  mark --all --status <s> [--from <cur>]  Bulk-mark all matching entries
  bookmark <id>                        Toggle the bookmark/star status of an entry

Entry filters (for entries / search / feed-entries):
  --status <s>      read | unread | removed (comma-separated to query several;
                     default for entry listings is unread)
  --offset <n>      pagination offset
  --limit <n>       result limit (recommend 20)
  --order <o>       id | status | published_at | category_title | category_id | author | title
  --direction <d>   asc | desc
  --before <ts> / --after <ts>   Unix ts, ISO date, "now", or relative like "7d"/"2h"
  --before-entry-id <id> / --after-entry-id <id>
  --starred <bool>  true/false
  --all            fetch and verify all pages (default --order id; --limit sets page size)

Entry output (including entry by ID):
  --fields <csv>   select entry fields instead of the --compact preset
  --compact        short summary (id/title/url/feed_id/feed/published_at/status/starred)
  --plain-text     strip HTML from content, with or without --compact

Bulk mark:
  --all            operate on all entries matching the filters
  --from <status>  current status to select (default unread)
  --feed-id <id>   restrict to a feed
  --search <q>     restrict to a search query
  --dry-run        print how many would be affected, apply nothing
  --yes            confirm a large batch without the guard

Options:
  -h, --help        Show this help
  -V, --version     Show version

Environment: MINIFLUX_URL and MINIFLUX_API_KEY (or MINIFLUX_API_TOKEN) are required.
Output: JSON on stdout, errors on stderr. Exit: 0 ok, 1 error.`;
}