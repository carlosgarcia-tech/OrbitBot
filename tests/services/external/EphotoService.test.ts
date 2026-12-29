/**
 * EphotoService.test.ts
 *
 * Pins the three-step ephoto flow used by the text-maker commands:
 * form fetch -> multipart submit -> create-image response mapping.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios from 'axios';
import { EphotoService } from '@/services/external/EphotoService.js';

vi.mock('axios');

const mockedGet = axios.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = axios.post as unknown as ReturnType<typeof vi.fn>;

const PAGE_URL = 'https://en.ephoto360.com/ice-text-effect-online-101.html';

const FORM_HTML = `
<html><body>
<form>
  <input id="build_server" value="https://en.ephoto360.com" />
  <input id="build_server_id" value="12" />
  <input id="token" value="tok-123" />
  <input id="submit" value="Generate" />
  <input type="radio" name="radio0[radio]" value="style-a" />
</form>
</body></html>`;

describe('EphotoService', () => {
  let service: EphotoService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new EphotoService();
  });

  it('submits the form and returns the generated image URL', async () => {
    mockedGet.mockResolvedValue({
      data: FORM_HTML,
      headers: { 'set-cookie': ['a=1; path=/', 'b=2; path=/'] },
    });
    mockedPost
      .mockResolvedValueOnce({
        data: '<html><textarea id="form_value">{"id":"payload-1"}</textarea></html>',
      })
      .mockResolvedValueOnce({
        data: { success: 1, fullsize_image: '/img/out.png', session_id: 'sess-1' },
      });

    const result = await service.generate(PAGE_URL, 'Hola mundo');

    expect(result).toEqual({
      status: true,
      image: 'https://en.ephoto360.com/img/out.png',
      session: 'sess-1',
    });
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet.mock.calls[0]?.[1]?.headers).toMatchObject({
      Origin: 'https://en.ephoto360.com',
      Referer: PAGE_URL,
    });

    const [submitUrl, form, submitConfig] = mockedPost.mock.calls[0] ?? [];
    expect(submitUrl).toBe(PAGE_URL);
    expect(form).toBeInstanceOf(FormData);
    expect((form as FormData).get('token')).toBe('tok-123');
    expect((form as FormData).get('build_server')).toBe('https://en.ephoto360.com');
    expect((form as FormData).get('build_server_id')).toBe('12');
    expect((form as FormData).get('radio0[radio]')).toBe('style-a');
    expect((form as FormData).get('text[]')).toBe('Hola mundo');
    expect(submitConfig?.headers?.Cookie).toBe('a=1; path=/; b=2; path=/');

    const [createUrl, payload, createConfig] = mockedPost.mock.calls[1] ?? [];
    expect(createUrl).toBe('https://en.ephoto360.com/effect/create-image');
    expect(payload).toEqual({ id: 'payload-1' });
    expect(createConfig?.headers).toMatchObject({
      Accept: '*/*',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    });
  });

  it('supports the input fallback for the payload and image field', async () => {
    mockedGet.mockResolvedValue({ data: FORM_HTML, headers: {} });
    mockedPost
      .mockResolvedValueOnce({
        data: '<html><input id="form_value_input" value="{&quot;id&quot;:&quot;payload-2&quot;}" /></html>',
      })
      .mockResolvedValueOnce({
        data: { image: '/img/fallback.jpg' },
      });

    const result = await service.generate(PAGE_URL, 'texto');

    expect(mockedPost.mock.calls[1]?.[1]).toEqual({ id: 'payload-2' });
    expect(result).toEqual({
      status: false,
      image: 'https://en.ephoto360.com/img/fallback.jpg',
      session: '',
    });
  });

  it('rejects when the provider omits the form payload or the image', async () => {
    mockedGet.mockResolvedValue({ data: FORM_HTML, headers: {} });
    mockedPost.mockResolvedValueOnce({ data: '<html></html>' });

    await expect(service.generate(PAGE_URL, 'texto')).rejects.toThrow(
      'Ephoto did not return a form payload',
    );

    mockedPost
      .mockResolvedValueOnce({ data: '<textarea id="form_value">{"id":"x"}</textarea>' })
      .mockResolvedValueOnce({ data: { success: 0 } });

    await expect(service.generate(PAGE_URL, 'texto')).rejects.toThrow(
      'Ephoto did not return an image',
    );
  });
});
