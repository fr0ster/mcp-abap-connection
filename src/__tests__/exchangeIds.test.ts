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
import { AdtOnPremConnector } from '../connection/AdtOnPremConnector.js';
import {
  type IRfcConversation,
  RfcTransport,
} from '../connection/RfcTransport.js';
import type { ILogger } from '../logger.js';
import { idsOf } from './helpers/exchangeLine.js';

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

/**
 * A stand-in for the native client: it answers each call with its own URI as
 * the body, after `delay(uri)` ms — so an answer says which request it is.
 */
function echoingClient(
  delay: (uri: string) => number = () => 0,
): IRfcConversation {
  return {
    alive: true,
    open: async () => {},
    close: async () => {},
    call: async (_fm, params) => {
      const uri = uriOf(params);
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
      'RFC[-/R\\x0aRFC[x/y] ← 200] → GET /a',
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
    const transport = new RfcTransport(
      () => echoingClient((uri) => (uri === '/first' ? 30 : 5)),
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

    // Two exchanges, two pairs of ids, one connection id.
    assert.strictEqual(byIds.size, 2, JSON.stringify(messages));
    const pairs = [...byIds.keys()].map((ids) => ids.split('/'));
    assert.strictEqual(pairs[0]?.[0], connection.getSessionId());
    assert.strictEqual(pairs[1]?.[0], connection.getSessionId());
    assert.notStrictEqual(pairs[0]?.[1], pairs[1]?.[1]);

    for (const [ids, exchange] of byIds) {
      const uri = exchange[0]?.endsWith('/first') ? '/first' : '/second';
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
    assert.strictEqual(ids.split('/')[0], connection.getSessionId());
    assert.deepStrictEqual(quiet, [
      { level: 'debug', message: `ADT[${ids}] GET /quiet → 200 (15 bytes)` },
    ]);
    // The next request is another exchange: its own request id.
    const loud = lines.find((line) => line.message.endsWith('→ GET /loud'));
    assert.notStrictEqual(idsOf(loud?.message ?? ''), ids);
  });
});
