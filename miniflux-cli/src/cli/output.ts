/**
 * Output helpers: JSON for data, plain text for messages and OPML.
 */

import type { EntryFilters } from "../api/types.ts";

export function printJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

export function printText(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}

export function printError(message: string): void {
  process.stderr.write(`Error: ${message}\n`);
}

/**
 * Sanitize a parsed JSON payload before printing: blank out Go zero-value
 * timestamps ("0001-01-01T00:00:00Z") so they don't pollute the output.
 */
export function sanitizeZeroDates(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(sanitizeZeroDates);
  if (data && typeof data === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      out[k] = v === "0001-01-01T00:00:00Z" ? null : sanitizeZeroDates(v);
    }
    return out;
  }
  return data;
}

type Entry = Record<string, unknown>;

function mapEntries(data: unknown, project: (entry: Entry) => Entry): unknown {
  if (Array.isArray(data)) return data.map(project);
  if (data && typeof data === "object" && "entries" in data && Array.isArray(data.entries)) {
    return { ...data, entries: data.entries.map(project) };
  }
  if (data && typeof data === "object" && "id" in data) return project(data as Entry);
  return data;
}

/** Compact is a preset; plain text adds the body to that preset. */
export function compactEntries(data: unknown, opts: { plainText?: boolean } = {}): unknown {
  const fields = new Set(["id", "title", "url", "feed_id", "published_at", "status", "starred"]);
  if (opts.plainText) fields.add("content");
  return mapEntries(data, (entry) => {
    const out = pick(entry, fields, opts.plainText);
    if (entry.feed && typeof entry.feed === "object") {
      const feed = entry.feed as Entry;
      if (feed.title !== undefined) out.feed = { id: feed.id, title: feed.title };
    }
    return out;
  });
}

/** Strip HTML tags from a content string (for --plain-text). */
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse a --fields option into the set of entry fields to keep.
 * Unknown fields are ignored; empty input means "keep all".
 */
export function parseFieldsOption(value: string | undefined): Set<string> | undefined {
  if (value === undefined) return undefined;
  const fields = value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (fields.length === 0) return undefined;
  return new Set(fields);
}

/** Strip HTML independently of projection, but only if content was selected. */
export function selectEntryFields(data: unknown, fields?: Set<string>, plainText = false): unknown {
  return mapEntries(data, (entry) => pick(entry, fields, plainText));
}

function pick(entry: Entry, fields?: Set<string>, plainText = false): Entry {
  const out: Entry = {};
  for (const key of fields ?? Object.keys(entry)) {
    if (Object.hasOwn(entry, key)) out[key] = entry[key];
  }
  if (plainText && typeof out.content === "string") out.content = stripHtml(out.content);
  return out;
}

/**
 * Resolve the printed status for an entry list, defaulting to unread when the
 * user did not pass --status (documents Miniflux's implicit default).
 */
export function effectiveStatus(filters: EntryFilters): string {
  const s = filters.status;
  if (s === undefined) return "unread";
  return Array.isArray(s) ? s.join(",") : s;
}
