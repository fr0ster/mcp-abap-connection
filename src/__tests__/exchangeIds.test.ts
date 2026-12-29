/**
 * Every log line of one exchange carries the same ids — the connection id and
 * the request id its headers carry — so an answer pairs with its request
 * exactly, however many requests interleave: `RFC[<connection-id>/<request-id>]`
 * on the RFC wire's lines, `ADT[<connection-id>/<request-id>]` on the
 * connection's.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
import type { ISapRfcConfig } from '@mcp-abap-adt/interfaces-auth-sap';
import type { SapConfig } from '../config/sapConfig.js';
import { AdtOnPremConnector } from '../connection/AdtOnPremConnector.js';
import { exchangeIds } from '../connection/exchangeIds.js';
import type {
  IAdtTransportRequest,
  IOnPremTransport,
} from '../connection/IAdtTransport.js';
import { OnPremHttpTransport } from '../connection/OnPremHttpTransport.js';
import {
  type IRfcConversation,
  RfcTransport,
} from '../connection/RfcTransport.js';
import type { ILogger } from '../logger.js';
import { bareLine, decodedIds, idsOf } from './helpers/exchangeLine.js';
import { httpClientStub } from './helpers/httpClientStub.js';
import { startSapStub } from './helpers/sapStub.js';
import { stubProvider } from './helpers/stubProvider.js';
import { holdsNoSession } from './helpers/transportStub.js';

interface Line {
  level: string;
  message: string;
}

function recorder(): { logger: ILogger; lines: Line[] } {
  const lines: Line[] = [];
  const at =
    (level: string) =>
    (message: string): void => {
      lines.push({ level, message });
    };
  return {
    lines,
    logger: {
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      debug: at('debug'),
    },
  };
}

/** The URI of the request line an `SADT_REST_RFC_ENDPOINT` call carries. */
function uriOf(params: Record<string, unknown>): string {
  const request = params.REQUEST;
  if (typeof request !== 'object' || request === null) return '';
  if (!('REQUEST_LINE' in request)) return '';
  const line = request.REQUEST_LINE;
  if (typeof line !== 'object' || line === null || !('URI' in line)) return '';
  return String(line.URI);
}

/** The header fields an `SADT_REST_RFC_ENDPOINT` call carries, by name. */
function fieldsOf(params: Record<string, unknown>): Map<string, string> {
  const fields = new Map<string, string>();
  const request = params.REQUEST;
  if (typeof request !== 'object' || request === null) return fields;
  if (!('HEADER_FIELDS' in request)) return fields;
  const list = request.HEADER_FIELDS;
  for (const field of Array.isArray(list) ? list : []) {
    if (typeof field === 'object' && field !== null) {
      if ('NAME' in field && 'VALUE' in field) {
        fields.set(String(field.NAME), String(field.VALUE));
      }
    }
  }
  return fields;
}

/** What one call handed the native client. */
interface Seen {
  uri: string;
  fields: Map<string, string>;
}

/**
 * A stand-in for the native client: it answers each call with its own URI as
 * the body, after `delay(uri)` ms — so an answer says which request it is —
 * and records what each call carried in `seen`.
 */
function echoingClient(
  delay: (uri: string) => number = () => 0,
  seen: Seen[] = [],
): IRfcConversation {
  return {
    alive: true,
    open: async () => {},
    close: async () => {},
    call: async (_fm, params) => {
      const uri = uriOf(params);
      seen.push({ uri, fields: fieldsOf(params) });
      await new Promise((resolve) => setTimeout(resolve, delay(uri)));
      return {
        RESPONSE: {
          STATUS_LINE: { STATUS_CODE: 200, REASON_PHRASE: 'OK' },
          HEADER_FIELDS: [],
          MESSAGE_BODY: Buffer.from(uri, 'utf-8'),
        },
      };
    },
  };
}

const failingClient: IRfcConversation = {
  alive: true,
  open: async () => {},
  close: async () => {},
  call: async () => {
    throw Object.assign(new Error('partner saphost:3300 not reached'), {
      key: 'RFC_COMMUNICATION_FAILURE',
      group: 1,
      code: 1,
      codeString: 'RFC_COMMUNICATION_FAILURE',
    });
  },
};

describe('the RFC wire lines carry the exchange ids', () => {
  it('writes every line of one exchange with the same RFC[<connection-id>/<request-id>]', async () => {
    const { logger, lines } = recorder();
    const transport = new RfcTransport(() => echoingClient(), logger, {
      logWire: true,
    });
    await transport.open();

    await transport.send({
      method: 'POST',
      url: '/sap/bc/adt/x',
      headers: {
        'sap-adt-connection-id': 'C1',
        'sap-adt-request-id': 'R1',
      },
      data: 'body',
    });

    const exchange = lines
      .map((line) => line.message)
      .filter((message) => message.startsWith('RFC['));
    assert.deepStrictEqual(exchange, [
      'RFC[C1/R1] → POST /sap/bc/adt/x',
      `RFC[C1/R1] HEADERS: ${JSON.stringify([
        { NAME: 'sap-adt-connection-id', VALUE: 'C1' },
        { NAME: 'sap-adt-request-id', VALUE: 'R1' },
        { NAME: 'Accept', VALUE: '*/*' },
        { NAME: 'Content-Type', VALUE: 'text/plain; charset=utf-8' },
      ])}`,
      'RFC[C1/R1] BODY (4 chars): body',
      'RFC[C1/R1] ← 200 OK (13 bytes)',
      'RFC[C1/R1] RESPONSE BODY: /sap/bc/adt/x',
    ]);
  });

  it('reads the header names without case, and writes - for an id the request does not carry', async () => {
    const { logger, lines } = recorder();
    const transport = new RfcTransport(() => echoingClient(), logger);
    await transport.open();

    await transport.send({
      method: 'GET',
      url: '/a',
      headers: { 'SAP-ADT-Request-Id': 'R2' },
    });
    await transport.send({ method: 'GET', url: '/b' });

    const exchange = lines
      .map((line) => line.message)
      .filter((message) => message.startsWith('RFC['));
    assert.deepStrictEqual(exchange, [
      'RFC[-/R2] → GET /a',
      'RFC[-/R2] ← 200 OK (2 bytes)',
      'RFC[-/-] → GET /b',
      'RFC[-/-] ← 200 OK (2 bytes)',
    ]);
  });

  it('escapes a code point that could break the line in an id of the caller', async () => {
    const { logger, lines } = recorder();
    const transport = new RfcTransport(() => echoingClient(), logger);
    await transport.open();

    await transport.send({
      method: 'GET',
      url: '/a',
      headers: { 'sap-adt-request-id': 'R\nRFC[x/y] ← 200' },
    });

    assert.strictEqual(
      lines[lines.length - 2]?.message,
      'RFC[-/R\\x0aRFC[x\\/y\\] ← 200] → GET /a',
    );
  });

  it('writes the failed call with the ids of its request', async () => {
    const { logger, lines } = recorder();
    const transport = new RfcTransport(() => failingClient, logger);
    await transport.open();

    await assert.rejects(
      transport.send({
        method: 'GET',
        url: '/a',
        headers: {
          'sap-adt-connection-id': 'C1',
          'sap-adt-request-id': 'R3',
        },
      }),
    );

    assert.deepStrictEqual(
      lines.filter((line) => line.message.startsWith('RFC[')),
      [
        { level: 'debug', message: 'RFC[C1/R3] → GET /a' },
        {
          level: 'error',
          message: 'RFC[C1/R3] call failed: RFC_COMMUNICATION_FAILURE',
        },
      ],
    );
  });
});

describe('the connection lines carry the same ids as the wire lines', () => {
  const config: ISapRfcConfig = {
    connectionType: 'rfc',
    authType: 'basic',
    username: 'USER',
    password: 'PASS',
    ashost: 'saphost',
    sysnr: '00',
    client: '100',
    language: 'EN',
  };

  it('pairs each answer with its request when two requests interleave', async () => {
    const { logger, lines } = recorder();
    // The first request is answered last.
    const seen: Seen[] = [];
    const transport = new RfcTransport(
      () => echoingClient((uri) => (uri === '/first' ? 30 : 5), seen),
      logger,
      { logWire: true },
    );
    const connection = new AdtOnPremConnector(
      config,
      new BasicAuthProvider('USER', 'PASS'),
      transport,
      logger,
    );
    await connection.connect();
    lines.length = 0;

    await Promise.all([
      connection.makeAdtRequest({
        method: 'GET',
        url: '/first',
        timeout: 1000,
      }),
      connection.makeAdtRequest({
        method: 'GET',
        url: '/second',
        timeout: 1000,
      }),
    ]);
    await connection.disconnect();

    // The exchanges' lines; a conversation's own (opened, reset) belong to
    // no exchange and carry no ids.
    const messages = lines
      .map((line) => line.message)
      .filter((message) => idsOf(message) !== undefined);
    const byIds = new Map<string, string[]>();
    for (const message of messages) {
      const ids = idsOf(message) ?? '';
      byIds.set(ids, [...(byIds.get(ids) ?? []), message]);
    }

    // Two exchanges, two pairs of ids.
    assert.strictEqual(byIds.size, 2, JSON.stringify(messages));

    for (const [ids, exchange] of byIds) {
      const uri = exchange[0]?.endsWith('/first') ? '/first' : '/second';
      // The ids are the ones the native call got for this request.
      const call = seen.find((each) => each.uri === uri);
      assert.deepStrictEqual(decodedIds(exchange[0] ?? ''), {
        connection: [call?.fields.get('sap-adt-connection-id')],
        request: [call?.fields.get('sap-adt-request-id')],
      });
      assert.strictEqual(
        call?.fields.get('sap-adt-connection-id'),
        connection.getSessionId(),
      );
      assert.deepStrictEqual(
        exchange.filter((message) => !message.includes(' HEADERS: ')),
        [
          `ADT[${ids}] Executing GET request to: ${uri}`,
          `RFC[${ids}] → GET ${uri}`,
          `RFC[${ids}] ← 200 OK (${uri.length} bytes)`,
          `RFC[${ids}] RESPONSE BODY: ${uri}`,
          `ADT[${ids}] Request succeeded with status 200`,
        ],
      );
    }

    // They did interleave: both were sent before the first was answered.
    const firstAnswered = messages.findIndex((message) =>
      message.endsWith('RESPONSE BODY: /first'),
    );
    const secondSent = messages.findIndex((message) =>
      message.endsWith('→ GET /second'),
    );
    assert.ok(secondSent < firstAnswered, JSON.stringify(messages));
  });

  it('writes a failed request with the ids of its wire lines', async () => {
    const { logger, lines } = recorder();
    // The logon succeeds; the request's call fails.
    const conversation: IRfcConversation = {
      ...echoingClient(),
      call: async (fm, params) => {
        if (uriOf(params) === '/broken') return failingClient.call(fm, params);
        return echoingClient().call(fm, params);
      },
    };
    const connection = new AdtOnPremConnector(
      config,
      new BasicAuthProvider('USER', 'PASS'),
      new RfcTransport(() => conversation, logger),
      logger,
    );
    await connection.connect();
    lines.length = 0;

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'GET',
        url: '/broken',
        timeout: 1000,
      }),
    );
    await connection.disconnect();

    const failed = lines.filter((line) => line.level === 'error');
    const ids = idsOf(failed[0]?.message ?? '');
    assert.ok(ids !== undefined, JSON.stringify(lines));
    assert.deepStrictEqual(
      failed.map((line) => line.message),
      [
        `RFC[${ids}] call failed: RFC_COMMUNICATION_FAILURE`,
        `ADT[${ids}] Request failed: RFC_COMMUNICATION_FAILURE`,
      ],
    );
  });

  it('writes the one quiet line of a noLog request with the same ids', async () => {
    const { logger, lines } = recorder();
    const transport = new RfcTransport(() => echoingClient(), logger, {
      logWire: true,
    });
    const connection = new AdtOnPremConnector(
      config,
      new BasicAuthProvider('USER', 'PASS'),
      transport,
      logger,
    );
    await connection.connect();
    lines.length = 0;

    await connection.makeAdtRequest({
      method: 'GET',
      url: '/quiet?secret=1',
      timeout: 1000,
      noLog: true,
    });
    const quiet = [...lines];
    await connection.makeAdtRequest({
      method: 'GET',
      url: '/loud',
      timeout: 1000,
    });
    await connection.disconnect();

    assert.strictEqual(quiet.length, 1, JSON.stringify(quiet));
    const ids = idsOf(quiet[0]?.message ?? '');
    assert.ok(ids !== undefined, JSON.stringify(quiet));
    assert.deepStrictEqual(decodedIds(quiet[0]?.message ?? '')?.connection, [
      connection.getSessionId(),
    ]);
    assert.deepStrictEqual(quiet, [
      { level: 'debug', message: `ADT[${ids}] GET /quiet → 200 (15 bytes)` },
    ]);
    // The next request is another exchange: its own request id.
    const loud = lines.find((line) => line.message.endsWith('→ GET /loud'));
    assert.notStrictEqual(idsOf(loud?.message ?? ''), ids);
  });
});

describe('the prefix reads back unambiguously', () => {
  const ids = (connection: string[], request: string[]) =>
    exchangeIds([
      ...connection.map((value) => ['sap-adt-connection-id', value] as const),
      ...request.map((value) => ['sap-adt-request-id', value] as const),
    ]);

  it('tells apart what a separator or an escape could make equal', () => {
    const written = [
      ids(['a/b'], ['c']),
      ids(['a'], ['b/c']),
      ids(['a]'], ['b']),
      ids(['a'], ['\n']),
      ids(['a'], ['\\x0a']),
      ids(['a'], ['']),
      ids(['a'], ['-']),
      ids(['a'], []),
      ids(['a'], ['b,c']),
      ids(['a'], ['b', 'c']),
      // Two lone surrogates, which a UTF-8 log would both write as U+FFFD.
      ids(['a'], ['\ud800']),
      ids(['a'], ['\udc00']),
    ];
    assert.strictEqual(
      new Set(written).size,
      written.length,
      written.join(' '),
    );
    // Each one survives UTF-8 as it is.
    for (const text of written) {
      assert.strictEqual(Buffer.from(text, 'utf-8').toString('utf-8'), text);
    }
  });

  it('decodes to what was sent, by the rule the tests read it with', () => {
    const cases: [string[], string[]][] = [
      [['a/b'], ['c]d']],
      [['x\\y'], ['\n\u2028']],
      [[''], ['-']],
      [['b,c'], ['p', 'q']],
      [['s'], ['\ud800']],
    ];
    for (const [connection, request] of cases) {
      assert.deepStrictEqual(
        decodedIds(`ADT[${ids(connection, request)}] line`),
        { connection, request },
      );
      assert.strictEqual(
        bareLine(`ADT[${ids(connection, request)}] line`),
        'line',
      );
    }
    assert.deepStrictEqual(decodedIds(`ADT[${ids([], [])}] line`), {
      connection: null,
      request: null,
    });
  });
});

describe('one record is one line', () => {
  it('writes a multi-line body, URI and status text escaped on one line', async () => {
    const { logger, lines } = recorder();
    const answering: IRfcConversation = {
      alive: true,
      open: async () => {},
      close: async () => {},
      call: async () => ({
        RESPONSE: {
          STATUS_LINE: { STATUS_CODE: 200, REASON_PHRASE: 'O\nK' },
          HEADER_FIELDS: [],
          MESSAGE_BODY: Buffer.from('line 1\nline 2\\x0a', 'utf-8'),
        },
      }),
    };
    const transport = new RfcTransport(() => answering, logger, {
      logWire: true,
    });
    await transport.open();

    await transport.send({
      method: 'POST',
      url: '/a\nb',
      headers: { 'sap-adt-request-id': 'R1', 'x-note': 'a\u2028b' },
      data: 'one\r\ntwo',
    });

    for (const line of lines) {
      assert.ok(!line.message.includes('\n'), line.message);
      assert.ok(!line.message.includes('\r'), line.message);
      assert.ok(!line.message.includes('\u2028'), line.message);
    }
    const messages = lines.map((line) => line.message);
    assert.ok(messages.includes('RFC[-/R1] → POST /a\\x0ab'));
    assert.ok(messages.includes('RFC[-/R1] BODY (8 chars): one\\x0d\\x0atwo'));
    assert.ok(messages.includes('RFC[-/R1] ← 200 O\\x0aK (17 bytes)'));
    assert.ok(
      messages.includes('RFC[-/R1] RESPONSE BODY: line 1\\x0aline 2\\\\x0a'),
    );
    const headers = messages.find((message) =>
      message.startsWith('RFC[-/R1] HEADERS: '),
    );
    // Still JSON, the same value.
    assert.deepStrictEqual(
      JSON.parse(bareLine(headers ?? '').slice('HEADERS: '.length))[1],
      { NAME: 'x-note', VALUE: 'a\u2028b' },
    );
  });
});

describe('the ids are the ones sent, attempt by attempt', () => {
  const rfcConfig: ISapRfcConfig = {
    connectionType: 'rfc',
    authType: 'basic',
    username: 'USER',
    password: 'PASS',
    ashost: 'saphost',
    sysnr: '00',
    client: '100',
    language: 'EN',
  };
  const httpConfig: SapConfig = {
    url: 'https://sap.example.com',
    authType: 'basic',
    username: 'u',
    password: 'p',
    client: '100',
  };

  /** A provider that writes its own request id, a new one each attempt. */
  function renamingProvider() {
    let attempt = 0;
    return stubProvider({
      authorize: [
        (target) => {
          attempt += 1;
          target.header('sap-adt-request-id', `P${attempt}`);
          return { ok: true };
        },
      ],
    });
  }

  function refusal(status: number, data: string): Error {
    return Object.assign(
      new Error(`Request failed with status code ${status}`),
      { response: { status, statusText: '', headers: {}, data } },
    );
  }

  it('takes the ids a credential provider wrote, as the wire received them', async () => {
    const { logger, lines } = recorder();
    const seen: Seen[] = [];
    const connection = new AdtOnPremConnector(
      rfcConfig,
      renamingProvider(),
      new RfcTransport(() => echoingClient(() => 0, seen), logger),
      logger,
    );
    await connection.connect();
    lines.length = 0;
    seen.length = 0;

    await connection.makeAdtRequest({ method: 'GET', url: '/a', timeout: 1 });
    await connection.disconnect();

    const sent = seen.find((each) => each.uri === '/a');
    assert.strictEqual(sent?.fields.get('sap-adt-request-id'), 'P1');
    const tagged = lines.filter((line) => idsOf(line.message) !== undefined);
    assert.ok(tagged.length >= 4, JSON.stringify(lines));
    for (const line of tagged) {
      assert.deepStrictEqual(decodedIds(line.message)?.request, ['P1']);
    }
  });

  it('writes a resend with the ids of the resend', async () => {
    const { logger, lines } = recorder();
    let sends = 0;
    /** The request id each attempt was sent with. */
    const sentIds: (string | undefined)[] = [];
    const transport: IOnPremTransport = {
      kind: 'stub',
      system: 'onprem',
      ...holdsNoSession,
      sessionEstablished: () => true,
      csrfToken: () => 'T',
      send: async (request) => {
        sends += 1;
        sentIds.push(request.headers?.['sap-adt-request-id']);
        throw sends === 1
          ? refusal(403, 'CSRF token validation failed')
          : refusal(500, 'boom');
      },
    };
    const connection = new AdtOnPremConnector(
      httpConfig,
      renamingProvider(),
      transport,
      logger,
    );
    await connection.connect();
    lines.length = 0;

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'PUT',
        url: '/a',
        timeout: 1,
        data: 'x',
      }),
    );
    await connection.disconnect();

    const requestOf = (text: string) =>
      decodedIds(
        lines.find((line) => bareLine(line.message).startsWith(text))
          ?.message ?? '',
      )?.request;
    assert.strictEqual(sends, 2, JSON.stringify(lines));
    assert.deepStrictEqual(sentIds, ['P1', 'P2']);
    // Each line names the attempt it is about, as that attempt was sent.
    assert.deepStrictEqual(requestOf('Executing PUT'), [sentIds[0]]);
    assert.deepStrictEqual(requestOf('Request failed'), [sentIds[0]]);
    assert.deepStrictEqual(requestOf('CSRF token validation failed'), [
      sentIds[0],
    ]);
    assert.deepStrictEqual(requestOf('CSRF retry failed'), [sentIds[1]]);
  });

  it('reads the caller headers of a mutation after the upfront CSRF fetch, as before', async () => {
    const headers: Record<string, string> = { 'X-Early': '1' };
    const sent: IAdtTransportRequest[] = [];
    let token: string | null = null;
    // The connect's establish leaves the caller's object alone.
    let connected = false;
    const transport: IOnPremTransport = {
      kind: 'stub',
      system: 'onprem',
      ...holdsNoSession,
      sessionEstablished: () => true,
      csrfToken: () => token,
      establish: async () => {
        // What the caller's object holds when the fetch has ended is what the
        // request is built from.
        if (connected) headers['X-Late'] = '1';
        token = 'T';
      },
      send: async (request) => {
        sent.push(request);
        return { status: 200, statusText: 'OK', headers: {}, data: '' };
      },
    };
    const connection = new AdtOnPremConnector(
      httpConfig,
      stubProvider(),
      transport,
      null,
    );
    await connection.connect();
    connected = true;
    token = null;
    sent.length = 0;

    await connection.makeAdtRequest({
      method: 'PUT',
      url: '/a',
      timeout: 1,
      data: 'x',
      headers,
    });
    await connection.disconnect();

    const put = sent.find((request) => request.method === 'PUT');
    assert.strictEqual(put?.headers?.['X-Late'], '1');
    assert.strictEqual(put?.headers?.['x-csrf-token'], 'T');
  });

  it('writes the upfront CSRF fetch failure and a session loss with the request ids', async () => {
    const { logger, lines } = recorder();
    // The connect's establish succeeds; the request's upfront fetch does not.
    let connected = false;
    const transport: IOnPremTransport = {
      kind: 'stub',
      system: 'onprem',
      ...holdsNoSession,
      sessionEstablished: () => true,
      csrfToken: () => null,
      establish: async () => {
        if (connected) throw new Error('no token today');
      },
      send: async () => {
        throw refusal(400, 'Session not found');
      },
    };
    const connection = new AdtOnPremConnector(
      httpConfig,
      stubProvider(),
      transport,
      logger,
    );
    await connection.connect();
    connected = true;
    lines.length = 0;

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'PUT',
        url: '/a',
        timeout: 1,
        data: 'x',
      }),
    );

    const line = (text: string) =>
      lines.find((each) => bareLine(each.message).startsWith(text));
    const executing = idsOf(line('Executing PUT')?.message ?? '');
    assert.ok(executing !== undefined, JSON.stringify(lines));
    assert.strictEqual(
      idsOf(line('Could not fetch CSRF token upfront')?.message ?? ''),
      executing,
      JSON.stringify(lines),
    );
    assert.strictEqual(
      idsOf(line('Session lost')?.message ?? ''),
      executing,
      JSON.stringify(lines),
    );
  });
});

describe('review: what the prefix and the fields name', () => {
  const rfcConfig: ISapRfcConfig = {
    connectionType: 'rfc',
    authType: 'basic',
    username: 'USER',
    password: 'PASS',
    ashost: 'saphost',
    sysnr: '00',
    client: '100',
    language: 'EN',
  };
  const BASE = 'http://sap.invalid';

  interface Entry {
    level: string;
    message: string;
    meta: unknown;
  }
  function metaRecorder(): { logger: ILogger; entries: Entry[] } {
    const entries: Entry[] = [];
    const at =
      (level: string) =>
      (message: string, meta?: unknown): void => {
        entries.push({ level, message, meta });
      };
    return {
      entries,
      logger: {
        info: at('info'),
        warn: at('warn'),
        error: at('error'),
        debug: at('debug'),
      },
    };
  }

  it('writes a session lost by the upfront CSRF fetch with the request prefix', async () => {
    const { logger, entries } = metaRecorder();
    let fetches = 0;
    const client = httpClientStub(async (request) => {
      if (request.url.includes('discovery')) {
        fetches += 1;
        return {
          status: 200,
          headers: {
            'x-csrf-token': `T${fetches}`,
            // The second fetch answers in another session.
            'set-cookie': `SAP_SESSIONID_STUB_100=S${fetches}; Path=/`,
          },
        };
      }
      return { status: 200, data: 'ok' };
    });
    const transport = new OnPremHttpTransport(() => ({}), null, {
      client: '100',
      baseUrl: BASE,
      httpClient: client,
    });
    const connection = new AdtOnPremConnector(
      { url: BASE, authType: 'basic', client: '100' },
      stubProvider(),
      transport,
      logger,
    );
    await connection.connect();
    transport.adoptCsrfToken(null);
    entries.length = 0;

    await connection
      .makeAdtRequest({ method: 'PUT', url: '/a', timeout: 1, data: 'x' })
      .catch(() => undefined);
    await connection.disconnect().catch(() => undefined);

    const lost = entries.find((entry) =>
      bareLine(entry.message).startsWith('Session lost'),
    );
    assert.ok(lost !== undefined, JSON.stringify(entries));
    const ids = decodedIds(lost.message);
    assert.deepStrictEqual(ids?.connection, [connection.getSessionId()]);
    assert.strictEqual(ids?.request?.length, 1);
    assert.match(ids?.request?.[0] ?? '', /^[0-9a-f]{32}$/);
  });

  /** A refusal of `body` over RFC, and the REQUEST_ERROR fields logged. */
  async function refusedOverRfc(
    options: { logWire?: boolean; maxLoggedBodyChars?: number },
    body: string,
  ) {
    const { logger, entries } = metaRecorder();
    const conversation: IRfcConversation = {
      ...echoingClient(),
      call: async (fm, params) =>
        uriOf(params) === '/refused'
          ? {
              RESPONSE: {
                STATUS_LINE: { STATUS_CODE: 500, REASON_PHRASE: 'Error' },
                HEADER_FIELDS: [],
                MESSAGE_BODY: Buffer.from(body, 'utf-8'),
              },
            }
          : echoingClient().call(fm, params),
    };
    const connection = new AdtOnPremConnector(
      rfcConfig,
      new BasicAuthProvider('USER', 'PASS'),
      new RfcTransport(() => conversation, null, options),
      logger,
    );
    await connection.connect();
    await assert.rejects(
      connection.makeAdtRequest({ method: 'GET', url: '/refused', timeout: 1 }),
    );
    await connection.disconnect();
    const failed = entries.find((entry) =>
      bareLine(entry.message).startsWith('Request failed'),
    );
    const meta = failed?.meta;
    assert.ok(typeof meta === 'object' && meta !== null);
    return 'data' in meta ? meta.data : undefined;
  }

  it('previews no refusal body over RFC without logWire', async () => {
    assert.strictEqual(await refusedOverRfc({}, 'secret\nbody'), undefined);
    assert.strictEqual(
      await refusedOverRfc(
        { logWire: true, maxLoggedBodyChars: 0 },
        'secret\nbody',
      ),
      undefined,
    );
  });

  it('cuts the preview at maxLoggedBodyChars and writes it on one line', async () => {
    assert.strictEqual(
      await refusedOverRfc(
        { logWire: true, maxLoggedBodyChars: 9 },
        'line1\nline2',
      ),
      'line1\\x0a',
    );
    // The limit is on what is logged: an escape that does not fit whole is
    // left out, never cut.
    assert.strictEqual(
      await refusedOverRfc(
        { logWire: true, maxLoggedBodyChars: 7 },
        'line1\nline2',
      ),
      'line1',
    );
  });

  /** A refusal of `body` over HTTP, and the REQUEST_ERROR fields logged. */
  async function refusedOverHttp(
    options: { logWire?: boolean; maxLoggedBodyChars?: number },
    body: string,
  ) {
    const { logger, entries } = metaRecorder();
    const stub = await startSapStub();
    try {
      stub.work('/sap/bc/adt/refused', [{ status: 500, body }]);
      const connection = new AdtOnPremConnector(
        { url: stub.baseUrl, authType: 'basic', client: '100' },
        stubProvider(),
        new OnPremHttpTransport(() => ({}), null, {
          client: '100',
          baseUrl: stub.baseUrl,
          ...options,
        }),
        logger,
      );
      await connection.connect();
      await assert.rejects(
        connection.makeAdtRequest({
          method: 'GET',
          url: '/sap/bc/adt/refused',
          timeout: 0,
        }),
      );
      await connection.disconnect();
    } finally {
      await stub.close();
    }
    const failed = entries.find((entry) =>
      bareLine(entry.message).startsWith('Request failed'),
    );
    const meta = failed?.meta;
    assert.ok(typeof meta === 'object' && meta !== null);
    return 'data' in meta ? meta.data : undefined;
  }

  it('previews no refusal body over HTTP without logWire, or with a limit of 0', async () => {
    assert.strictEqual(await refusedOverHttp({}, 'secret\nbody'), undefined);
    assert.strictEqual(
      await refusedOverHttp(
        { logWire: true, maxLoggedBodyChars: 0 },
        'secret\nbody',
      ),
      undefined,
    );
  });

  it('cuts the HTTP preview at maxLoggedBodyChars and writes it on one line', async () => {
    assert.strictEqual(
      await refusedOverHttp(
        { logWire: true, maxLoggedBodyChars: 9 },
        'line1\nline2',
      ),
      'line1\\x0a',
    );
    // The limit is on what is logged: an escape that does not fit whole is
    // left out, never cut.
    assert.strictEqual(
      await refusedOverHttp(
        { logWire: true, maxLoggedBodyChars: 7 },
        'line1\nline2',
      ),
      'line1',
    );
  });

  it('caps the HTTP preview at 200 characters with logWire', async () => {
    assert.strictEqual(
      await refusedOverHttp({ logWire: true }, 'x'.repeat(500)),
      'x'.repeat(200),
    );
  });

  it('escapes the method of the Executing line', async () => {
    const { logger, entries } = metaRecorder();
    const transport: IOnPremTransport = {
      kind: 'stub',
      system: 'onprem',
      ...holdsNoSession,
      sessionEstablished: () => true,
      send: async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        data: '',
      }),
    };
    const connection = new AdtOnPremConnector(
      rfcConfig,
      stubProvider(),
      transport,
      logger,
    );
    await connection.connect();
    await connection.makeAdtRequest({
      method: 'get\nX',
      url: '/a',
      timeout: 1,
    });
    await connection.disconnect();
    const executing = entries.find((entry) =>
      bareLine(entry.message).startsWith('Executing'),
    );
    assert.strictEqual(
      bareLine(executing?.message ?? ''),
      'Executing GET\\x0aX request to: /a',
    );
  });
});
