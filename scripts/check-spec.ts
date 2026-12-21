// Tells whether the Mercos documentation changed since the last `pnpm spec`, with two requests.
// Usage: node scripts/check-spec.ts [--update]
// It compares the time Mercos last saved its OpenAPI file, which every reference page reports, and the
// hash of the page index, which changes when a page is added, removed, renamed or summarized differently.
// Exits with 1 when the documentation changed. With --update, records the current state instead.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { download, INDEX_URL, parseIndex } from "./lib/docs.ts";

const PAGE_URL = "https://docs.mercos.com/reference/obter-todos-os-pedidos";
const STATE_FILE = "spec/upstream.json";

interface Upstream {
  /** When Mercos last saved the OpenAPI file, as the documentation site reports it. */
  updatedAt: string;
  /** Reference pages in the index. */
  pages: number;
  /** SHA-256 of the index text. */
  indexSha256: string;
}

const [html, index] = await Promise.all([download(PAGE_URL), download(INDEX_URL)]);

const state = html.match(/<script id="ssr-props"[^>]*>([\s\S]*?)<\/script>/)?.[1];
if (!state) throw new Error("The page no longer embeds its state. The documentation site changed its layout.");
const updatedAt = (JSON.parse(state) as { apiDefinitions?: { updated_at?: string }[] }).apiDefinitions?.[0]?.updated_at;
if (!updatedAt) throw new Error("The page state no longer reports when the OpenAPI file was saved.");

const current: Upstream = {
  updatedAt,
  pages: parseIndex(index).length,
  indexSha256: createHash("sha256").update(index).digest("hex"),
};

if (process.argv.includes("--update")) {
  writeFileSync(STATE_FILE, `${JSON.stringify(current, null, 2)}\n`);
  console.log(`Recorded the upstream state: ${current.pages} pages, OpenAPI file saved by Mercos at ${updatedAt}.`);
} else {
  const known = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Upstream;
  const changes = [
    known.updatedAt !== current.updatedAt &&
      `the OpenAPI file was saved at ${current.updatedAt} (recorded: ${known.updatedAt})`,
    known.indexSha256 !== current.indexSha256 &&
      `the page index changed (${known.pages} pages recorded, ${current.pages} now)`,
  ].filter(Boolean);
  if (changes.length === 0) {
    console.log(`No change upstream since ${current.updatedAt}.`);
  } else {
    console.error(
      `The Mercos documentation changed: ${changes.join("; ")}. ` +
        `Run "pnpm spec:fetch --refresh", then "pnpm spec", and read the diff.`,
    );
    process.exitCode = 1;
  }
}
