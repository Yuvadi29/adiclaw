import { tool } from "ai";
import { z } from "zod";
import { settings } from "../../config/settings";
import type Firecrawl from "@mendable/firecrawl-js";

let client: Firecrawl | null = null;

// Imported on first use to keep startup fast
async function getClient(): Promise<Firecrawl> {
  if (client) return client;
  const { default: FirecrawlClient } = await import("@mendable/firecrawl-js");
  client = new FirecrawlClient({
    apiKey: settings().keys.firecrawl,
  });
  return client;
}

function clip(s: string, n = 8000): string {
  return s.length > n ? s.slice(0, n) + "\n…[truncated]" : s;
}

export function createWebTools() {
  return {
    web_search: tool({
      description: "Search the web. Returns title/url/snippet list.",
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(10).optional().default(5),
      }),
      execute: async ({ query, limit }) => {
        const res = await (await getClient()).search(query, {
          limit,
          sources: ["web"],
        });

        const items = (res.web ?? []).slice(0, limit);

        const out =
          items
            .map((d, i) => {
              const title = ("title" in d && d.title) || "(untitled)";
              const url = ("url" in d && d.url) || "";
              const snip = ("snippet" in d && d.snippet) || "";
              return `${i + 1}. ${title}\n   ${url}\n   ${snip}`;
            })
            .join("\n\n") || "(no result)";


        return clip(out);
      },
    }),

     web_crawl: tool({
      description: 'Scrape a URL into markdown text.',
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }) => {
        const doc = await (await getClient()).scrape(url, { formats: ['markdown'] });
        const md = (doc as { markdown?: string }).markdown ?? '';
        return clip(md) || '(empty)';
      },
    }),

    fetch_url: tool({
      description: 'HTTP GET for a URL. Returns response body.',
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }, { abortSignal }) => {
        const r = await fetch(url, { redirect: 'follow', signal: abortSignal });
        const body = await r.text();
        const out = clip(body, 16_000);
        return `HTTP ${r.status}\n\n${out}`;
      },
    }),
  };
}