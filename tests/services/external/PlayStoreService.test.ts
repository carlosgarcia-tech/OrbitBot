/**
 * PlayStoreService.test.ts
 *
 * Direct Google Play search (no third-party scraper dependency) restores
 * !playstore. Pins term search, exact-match cards and pagination mapping.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios from 'axios';
import { PlayStoreService, playStoreService } from '@/services/external/PlayStoreService.js';

vi.mock('axios');

const mockedGet = axios.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = axios.post as unknown as ReturnType<typeof vi.fn>;

interface AppFixture {
  appId: string;
  title: string;
  developer: string;
  score: number;
}

function searchEntry(app: AppFixture): unknown[] {
  const row: unknown[] = [];
  row[0] = [app.appId];
  row[3] = app.title;
  row[4] = [null, app.score];
  row[14] = app.developer;
  return [row];
}

function exactEntry(app: AppFixture): unknown[] {
  const root: unknown[] = [];
  const index16: unknown[] = [];
  const index2: unknown[] = [];
  index2[0] = [app.title];
  index2[51] = [[null, app.score]];
  index2[68] = [app.developer];
  index16[2] = index2;
  index16[3] = [];
  (index16[3] as unknown[])[12] = [[app.appId]];
  root[16] = index16;
  return root;
}

function searchHtml(
  entries: AppFixture[],
  options: { token?: string; exact?: AppFixture } = {},
): string {
  const section: unknown[] = [];
  const tokenData = options.token ? [null, null, null, [null, options.token]] : null;
  section[22] = [entries.map(searchEntry), tokenData];
  if (options.exact) section[23] = exactEntry(options.exact);
  const ds4: unknown[] = [];
  ds4[0] = [];
  (ds4[0] as unknown[])[1] = [section];
  return `<script>AF_initDataCallback({key: 'ds:4', hash: '1', data:${JSON.stringify(ds4)}, sideChannel: {}});</script>`;
}

function nextEntry(app: AppFixture): unknown[] {
  const entry: unknown[] = [];
  entry[2] = app.title;
  entry[12] = [app.appId];
  entry[4] = [[[app.developer]]];
  entry[6] = [];
  (entry[6] as unknown[])[0] = [];
  ((entry[6] as unknown[])[0] as unknown[])[2] = [];
  (((entry[6] as unknown[])[0] as unknown[])[2] as unknown[])[1] = [null, app.score];
  return entry;
}

function batchResponse(entries: AppFixture[], token?: string): string {
  const inner: unknown[] = [];
  inner[0] = [];
  (inner[0] as unknown[])[0] = [];
  ((inner[0] as unknown[])[0] as unknown[])[0] = entries.map(nextEntry);
  const holder = (inner[0] as unknown[])[0] as unknown[];
  holder[7] = [null, token];
  const outer = [[null, null, JSON.stringify(inner)]];
  return `)]}'\n${JSON.stringify(outer)}`;
}

describe('PlayStoreService', () => {
  let service: PlayStoreService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new PlayStoreService();
  });

  it('searches apps by term and maps the result', async () => {
    mockedGet.mockResolvedValue({
      data: searchHtml([
        { appId: 'com.whatsapp', title: 'WhatsApp', developer: 'Meta', score: 4.1 },
        { appId: 'x', title: 'Other', developer: 'Meta', score: 4.1 },
      ]),
    });

    const results = await service.search('whatsapp');

    expect(results).toEqual([
      { appId: 'com.whatsapp', title: 'WhatsApp', developer: 'Meta', score: 4.1 },
      { appId: 'x', title: 'Other', developer: 'Meta', score: 4.1 },
    ]);
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(String(mockedGet.mock.calls[0]?.[0])).toContain('q=whatsapp');
  });

  it('prepends the exact-match featured card without duplicating it', async () => {
    mockedGet.mockResolvedValue({
      data: searchHtml(
        [{ appId: 'com.whatsapp', title: 'WhatsApp', developer: 'Meta', score: 4.1 }],
        {
          exact: { appId: 'com.exact', title: 'WhatsApp Exact', developer: 'Meta', score: 4.5 },
        },
      ),
    });

    const results = await service.search('whatsapp');

    expect(results.map(app => app.appId)).toEqual(['com.exact', 'com.whatsapp']);
    expect(results[0]).toEqual({
      appId: 'com.exact',
      title: 'WhatsApp Exact',
      developer: 'Meta',
      score: 4.5,
    });
  });

  it('follows the pagination token and deduplicates apps', async () => {
    mockedGet.mockResolvedValue({
      data: searchHtml([{ appId: 'first', title: 'First', developer: 'Dev', score: 4.0 }], {
        token: 'NEXT_TOKEN',
      }),
    });
    mockedPost.mockResolvedValue({
      data: batchResponse(
        [
          { appId: 'first', title: 'First', developer: 'Dev', score: 4.0 },
          { appId: 'second', title: 'Second', developer: 'Dev 2', score: 4.2 },
        ],
        undefined,
      ),
    });

    const results = await service.search('apps');

    expect(results.map(app => app.appId)).toEqual(['first', 'second']);
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(String(mockedPost.mock.calls[0]?.[0])).toContain('batchexecute');
    expect(String(mockedPost.mock.calls[0]?.[1])).toContain('NEXT_TOKEN');
  });

  it('returns an empty list for blank terms and pages without results', async () => {
    expect(await service.search('   ')).toEqual([]);
    expect(mockedGet).not.toHaveBeenCalled();

    mockedGet.mockResolvedValue({ data: '<html><body>Nothing here</body></html>' });
    expect(await service.search('nothing')).toEqual([]);
  });

  it('exposes a shared singleton', () => {
    expect(playStoreService).toBeInstanceOf(PlayStoreService);
  });
});
