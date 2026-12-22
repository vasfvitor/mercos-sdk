import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const INDEX_URL = "https://docs.mercos.com/llms.txt";
const CACHE_DIR = ".cache/docs";
export const INDEX_FILE = `${CACHE_DIR}/llms.txt`;
export const PAGES_DIR = `${CACHE_DIR}/pages`;
export const SPEC_FILE = "spec/mercos-openapi.json";

/** The pause between two pages, and the base of the wait before a retry. */
export const DELAY_MS = 400;
const MAX_ATTEMPTS = 4;

export async function download(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { "User-Agent": "mercos-sdk spec scripts" } });
    if (response.ok) return await response.text();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === MAX_ATTEMPTS) throw new Error(`${response.status} while downloading ${url}`);
    await sleep(DELAY_MS * 2 ** attempt);
  }
}

export interface PageRef {
  title: string;
  url: string;
  slug: string;
  file: string;
}

/**
 * The index nests each route page under its resource page, indented, and may follow a link with
 * ": summary". Every link to a reference page must parse: a format change that hides some of them
 * would otherwise shrink the specification with no error.
 */
export function parseIndex(text: string): PageRef[] {
  const pages: PageRef[] = [];
  for (const match of text.matchAll(/^[ \t]*- \[(.+?)\]\((https:\/\/docs\.mercos\.com\/reference\/(.+?)\.md)\)/gm)) {
    const [, title, url, rawSlug] = match;
    const slug = decodeURIComponent(rawSlug!);
    pages.push({ title: title!, url: url!, slug, file: `${PAGES_DIR}/${encodeURIComponent(slug)}.md` });
  }
  const links = text.split("https://docs.mercos.com/reference/").length - 1;
  if (pages.length === 0 || pages.length !== links)
    throw new Error(
      `Read ${pages.length} of the ${links} page links in ${INDEX_URL}. Its format changed: fix parseIndex.`,
    );
  return pages;
}

export function readIndex(): PageRef[] {
  if (!existsSync(INDEX_FILE)) throw new Error(`Index missing at ${INDEX_FILE}. Run "pnpm spec:fetch" first.`);
  return parseIndex(readFileSync(INDEX_FILE, "utf8"));
}

/** Prose-only pages embed no OpenAPI document. */
export function extractOpenApi(markdown: string): Record<string, unknown> | undefined {
  const match = markdown.match(/# OpenAPI definition\s*\n+(`{3,})json\n([\s\S]*?)\n\1/);
  return match ? (JSON.parse(match[2]!) as Record<string, unknown>) : undefined;
}

/** Some examples were published as JSON inside a string. Text that isn't JSON stays as it is. */
export function unwrap(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
