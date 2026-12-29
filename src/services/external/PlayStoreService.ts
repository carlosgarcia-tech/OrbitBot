/**
 * PlayStoreService.ts
 *
 * Direct Google Play web search. Reads the embedded AF_initDataCallback payload
 * and maps the app cards without relying on third-party scraper packages.
 *
 * @author **Carlos G**
 * @created 2026-11-17
 */

import axios from 'axios';

const BASE_URL = 'https://play.google.com';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESULTS = 10;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const NEXT_PAGE_BODY_PREFIX =
  'f.req=%5B%5B%5B%22qnKhOb%22%2C%22%5B%5Bnull%2C%5B%5B10%2C%5B10%2C100%5D%5D%2Ctrue%2Cnull%2C%5B96%2C27%2C4%2C8%2C57%2C30%2C110%2C79%2C11%2C16%2C49%2C1%2C3%2C9%2C12%2C104%2C55%2C56%2C51%2C10%2C34%2C77%5D%5D%2Cnull%2C%5C%22';
const NEXT_PAGE_BODY_SUFFIX = '%5C%22%5D%5D%22%2Cnull%2C%22generic%22%5D%5D%5D';

export interface PlayStoreApp {
  appId: string;
  title: string;
  developer: string;
  score: number;
}

interface FieldPaths {
  title: Array<string | number>;
  appId: Array<string | number>;
  developer: Array<string | number>;
  score: Array<string | number>;
}

interface SearchPage {
  apps: PlayStoreApp[];
  token?: string;
}

const SEARCH_FIELDS: FieldPaths = {
  title: [0, 3],
  appId: [0, 0, 0],
  developer: [0, 14],
  score: [0, 4, 1],
};

const EXACT_MATCH_FIELDS: FieldPaths = {
  title: [16, 2, 0, 0],
  appId: [16, 3, 12, 0, 0],
  developer: [16, 2, 68, 0],
  score: [16, 2, 51, 0, 1],
};

const NEXT_PAGE_FIELDS: FieldPaths = {
  title: [2],
  appId: [12, 0],
  developer: [4, 0, 0, 0],
  score: [6, 0, 2, 1, 1],
};

function getPath(value: unknown, path: Array<string | number>): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current)) {
      if (typeof key !== 'number') return undefined;
      current = current[key];
    } else if (current !== null && typeof current === 'object') {
      current = (current as Record<string, unknown>)[String(key)];
    } else {
      return undefined;
    }
  }
  return current;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toScore(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function mapApp(entry: unknown, fields: FieldPaths): PlayStoreApp {
  return {
    appId: toText(getPath(entry, fields.appId)),
    title: toText(getPath(entry, fields.title)) || 'Sin título',
    developer: toText(getPath(entry, fields.developer)) || 'Desconocido',
    score: toScore(getPath(entry, fields.score)),
  };
}

export function parseScriptData(html: string): Record<string, unknown> {
  const blocks = html.match(/>AF_initDataCallback[\s\S]*?<\/script/g) ?? [];
  const parsed: Record<string, unknown> = {};
  for (const block of blocks) {
    const keyMatch = block.match(/(ds:.*?)'/);
    const valueMatch = block.match(/data:([\s\S]*?), sideChannel: {}}\);<\//);
    if (!keyMatch || !valueMatch) continue;
    try {
      parsed[keyMatch[1]] = JSON.parse(valueMatch[1]);
    } catch {
      // Skip malformed script payloads from Google.
    }
  }
  return parsed;
}

function extractInitialPage(data: Record<string, unknown>): SearchPage {
  const sections = getPath(data, ['ds:4', 0, 1]);
  if (!Array.isArray(sections)) return { apps: [] };

  const apps: PlayStoreApp[] = [];
  let token: string | undefined;

  for (const section of sections) {
    const sectionApps = getPath(section, [22, 0]);
    if (!Array.isArray(sectionApps) || sectionApps.length === 0) continue;
    token = toText(getPath(section, [22, 1, 3, 1])) || undefined;
    for (const entry of sectionApps) {
      const app = mapApp(entry, SEARCH_FIELDS);
      if (app.appId) apps.push(app);
    }
    break;
  }

  for (const section of sections) {
    const candidate = getPath(section, [23]);
    if (!Array.isArray(candidate)) continue;
    const exact = mapApp(candidate, EXACT_MATCH_FIELDS);
    if (exact.appId && !apps.some(app => app.appId === exact.appId)) {
      apps.unshift(exact);
      break;
    }
  }

  return { apps, token };
}

function extractNextPage(data: unknown): SearchPage {
  const entries = getPath(data, [0, 0, 0]);
  if (!Array.isArray(entries)) return { apps: [] };
  const apps = entries.map(entry => mapApp(entry, NEXT_PAGE_FIELDS)).filter(app => app.appId);
  return {
    apps,
    token: toText(getPath(data, [0, 0, 7, 1])) || undefined,
  };
}

async function fetchNextPage(token: string): Promise<SearchPage> {
  const url =
    `${BASE_URL}/_/PlayStoreUi/data/batchexecute?rpcids=qnKhOb` +
    `&f.sid=-697906427155521722&bl=boq_playuiserver_20190903.08_p0` +
    `&hl=en&gl=us&authuser&soc-app=121&soc-platform=1&soc-device=1&_reqid=1065213`;
  const response = await axios.post<string>(
    url,
    `${NEXT_PAGE_BODY_PREFIX}${token}${NEXT_PAGE_BODY_SUFFIX}`,
    {
      timeout: REQUEST_TIMEOUT_MS,
      responseType: 'text',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': USER_AGENT,
      },
    },
  );

  const raw = typeof response.data === 'string' ? response.data : String(response.data);
  const outer = JSON.parse(raw.substring(5)) as unknown;
  const innerRaw = getPath(outer, [0, 2]);
  if (typeof innerRaw !== 'string') return { apps: [] };
  const inner = JSON.parse(innerRaw) as unknown;
  if (inner === null) return { apps: [] };
  return extractNextPage(inner);
}

export class PlayStoreService {
  /** Term search (max 10 results). */
  async search(term: string): Promise<PlayStoreApp[]> {
    const query = term.trim();
    if (!query) return [];

    const url =
      `${BASE_URL}/store/search?c=apps&q=${encodeURIComponent(query)}` + `&hl=en&gl=us&price=0`;
    const response = await axios.get<string>(url, {
      timeout: REQUEST_TIMEOUT_MS,
      responseType: 'text',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': USER_AGENT,
      },
    });

    let page = extractInitialPage(parseScriptData(String(response.data)));
    const results: PlayStoreApp[] = [];
    const seen = new Set<string>();

    const append = (apps: PlayStoreApp[]): number => {
      let added = 0;
      for (const app of apps) {
        if (seen.has(app.appId)) continue;
        seen.add(app.appId);
        results.push(app);
        added++;
        if (results.length >= MAX_RESULTS) break;
      }
      return added;
    };

    append(page.apps);
    while (results.length < MAX_RESULTS && page.token) {
      page = await fetchNextPage(page.token);
      if (page.apps.length === 0) break;
      if (append(page.apps) === 0 && !page.token) break;
    }

    return results.slice(0, MAX_RESULTS);
  }
}

export const playStoreService = new PlayStoreService();
