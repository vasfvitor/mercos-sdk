// Usage: node scripts/fetch-spec.ts [--refresh]
// Without --refresh, pages already in the cache aren't downloaded again.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { DELAY_MS, download, INDEX_FILE, INDEX_URL, PAGES_DIR, parseIndex } from "./lib/docs.ts";

const refresh = process.argv.includes("--refresh");

mkdirSync(PAGES_DIR, { recursive: true });
const indexText = await download(INDEX_URL);
writeFileSync(INDEX_FILE, indexText);
const pages = parseIndex(indexText);

let downloaded = 0;
for (const page of pages) {
  if (!refresh && existsSync(page.file)) continue;
  writeFileSync(page.file, await download(page.url));
  downloaded++;
  await sleep(DELAY_MS);
}
console.log(
  `${pages.length} pages in the index, ${downloaded} downloaded, ${pages.length - downloaded} from the cache.`,
);
