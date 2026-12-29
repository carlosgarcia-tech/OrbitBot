/**
 * EphotoService.ts
 *
 * Minimal ephoto360/textpro client used by the text-maker commands. Keeps the
 * same three-step flow as mumaker (form page -> submit -> create-image) without
 * pulling in a vulnerable HTML scraping stack.
 *
 * @author **Carlos G**
 */

import axios from 'axios';
import { DomUtils, parseDocument } from 'htmlparser2';

const REQUEST_TIMEOUT_MS = 15_000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36 Edg/115.0.1901.188';
const HTML_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';

export interface EphotoResult {
  status: boolean;
  image: string;
  session: string;
}

interface EphotoForm {
  server: string;
  serverId: string;
  token: string;
  submit: string;
  radios: string[];
}

function buildHeaders(url: string, cookie: string, accept: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    Origin: new URL(url).origin,
    Referer: url,
    'User-Agent': USER_AGENT,
  };
  if (cookie) headers.Cookie = cookie;
  return headers;
}

function cookieHeader(setCookie: unknown): string {
  if (Array.isArray(setCookie)) return setCookie.map(String).join('; ');
  return typeof setCookie === 'string' ? setCookie : '';
}

function parseForm(html: string): EphotoForm {
  const document = parseDocument(html);
  const inputValue = (id: string): string => {
    const element = DomUtils.findOne(node => node.attribs?.id === id, document.children, true);
    return element?.attribs.value ?? '';
  };
  const radios = DomUtils.findAll(
    node => node.name === 'input' && node.attribs?.name === 'radio0[radio]',
    document.children,
  )
    .map(node => node.attribs.value)
    .filter((value): value is string => typeof value === 'string');

  return {
    server: inputValue('build_server'),
    serverId: inputValue('build_server_id'),
    token: inputValue('token'),
    submit: inputValue('submit'),
    radios,
  };
}

function createFormData(form: EphotoForm, text: string): FormData {
  const body = new FormData();
  if (form.radios.length > 0) {
    const radio = form.radios[Math.floor(Math.random() * form.radios.length)];
    if (radio !== undefined) body.append('radio0[radio]', radio);
  }
  body.append('submit', form.submit);
  body.append('token', form.token);
  body.append('build_server', form.server);
  body.append('build_server_id', String(Number(form.serverId)));
  body.append('text[]', text);
  return body;
}

function extractFormPayload(html: string): string {
  const document = parseDocument(html);
  const findById = (id: string) =>
    DomUtils.findOne(node => node.attribs?.id === id, document.children, true);
  const formValue = findById('form_value');
  const formValueInput = findById('form_value_input');

  return (
    (formValue ? DomUtils.textContent(formValue).trim() : '') ||
    (formValueInput ? DomUtils.textContent(formValueInput).trim() : '') ||
    (formValue?.attribs.value?.trim() ?? '') ||
    (formValueInput?.attribs.value?.trim() ?? '')
  );
}

function parseFormPayload(html: string): unknown {
  const raw = extractFormPayload(html);
  if (!raw) throw new Error('Ephoto did not return a form payload');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Ephoto returned an invalid form payload');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Ephoto returned an invalid form payload');
  }
  return parsed;
}

function toResult(raw: unknown, server: string): EphotoResult {
  let data = raw;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error('Ephoto returned an invalid response');
    }
  }
  if (data === null || typeof data !== 'object') {
    throw new Error('Ephoto returned an invalid response');
  }

  const record = data as Record<string, unknown>;
  const path =
    (typeof record.fullsize_image === 'string' && record.fullsize_image) ||
    (typeof record.image === 'string' && record.image) ||
    '';
  if (!path) throw new Error('Ephoto did not return an image');

  return {
    status: Boolean(record.success),
    image: `${server}${path}`,
    session: typeof record.session_id === 'string' ? record.session_id : '',
  };
}

export class EphotoService {
  async generate(pageUrl: string, text: string): Promise<EphotoResult> {
    const initial = await axios.get<string>(pageUrl, {
      headers: buildHeaders(pageUrl, '', HTML_ACCEPT),
      timeout: REQUEST_TIMEOUT_MS,
      responseType: 'text',
    });
    const cookie = cookieHeader(initial.headers?.['set-cookie']);
    const form = parseForm(String(initial.data));
    const body = createFormData(form, text);

    const submitted = await axios.post<string>(pageUrl, body, {
      headers: buildHeaders(pageUrl, cookie, HTML_ACCEPT),
      timeout: REQUEST_TIMEOUT_MS,
      responseType: 'text',
    });
    const payload = parseFormPayload(String(submitted.data));

    const origin = new URL(pageUrl).origin;
    const created = await axios.post<unknown>(`${origin}/effect/create-image`, payload, {
      headers: {
        ...buildHeaders(pageUrl, cookie, '*/*'),
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    return toResult(created.data, form.server);
  }
}

export const ephotoService = new EphotoService();
