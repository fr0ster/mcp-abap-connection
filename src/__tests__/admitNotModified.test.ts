/**
 * `admitNotModified: true` makes a `304 Not Modified` the caller's answer —
 * its headers and an empty body — instead of a refusal. Every other status
 * keeps the verdict it has without the flag, and every resend stays as it is:
 * the CSRF recovery, the resend after a credential renewal and the resend on a
 * dead pooled socket (#314) carry the same admission, since they send the same
 * request again.
 *
 * Through the real `makeAdtRequest` and each shipped wire at its seam: a real
 * local server under the HTTP wire, a conversation stub under `RfcTransport`.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
import type { IAbapRequestOptions } from '@mcp-abap-adt/interfaces-adt-connection';
import type { IAuthProvider } from '@mcp-abap-adt/interfaces-auth';
import type { ISapRfcConfig } from '@mcp-abap-adt/interfaces-auth-sap';
import { AdtOnPremConnector } from '../connection/AdtOnPremConnector.js';
import { refusalOf } from '../connection/IAdtTransport.js';
import { OnPremHttpTransport } from '../connection/OnPremHttpTransport.js';
import {
  type IRfcConversation,
  type RfcConversationFactory,
  RfcTransport,
} from '../connection/RfcTransport.js';
import type { ILogger } from '../logger.js';
import { stubProvider } from './helpers/stubProvider.js';

const DISCOVERY = '/sap/bc/adt/core/discovery';
const WORK = '/sap/bc/adt/oo/classes/zcl_x/source/main';
const ELSEWHERE = '/sap/bc/adt/elsewhere';
const ETAG = '"20261201000000"';

interface Answer {
  /** `0`: the socket is destroyed, no byte written. */
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

interface Sap {
  baseUrl: string;
  /** Answers for the next work requests; past the end, `200 ok`. */
  work: Answer[];
  /** Answers for the next discovery requests; past the end, a token. */
  discovery: Answer[];
  arrivals: [string, string, number][];
  close(): Promise<void>;
}

async function startSap(): Promise<Sap> {
  const sap: Sap = {
    baseUrl: '',
    work: [],
    discovery: [],
    arrivals: [],
    close: async () => {},
  };
  let issued = 0;
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? '';
      const queue = path === DISCOVERY ? sap.discovery : sap.work;
      const answer = queue.shift() ?? {
        status: 200,
        body: path === DISCOVERY ? '<service/>' : 'ok',
        headers:
          path === DISCOVERY
            ? {
                'x-csrf-token': `T${++issued}`,
                'set-cookie': 'SAP_SESSIONID_STUB_100=S1; Path=/',
              }
            : {},
      };
      sap.arrivals.push([req.method ?? '', path, answer.status]);
      if (answer.status === 0) {
        req.socket.destroy();
        return;
      }
      res.writeHead(answer.status, {
        'content-type': 'text/plain',
        ...answer.headers,
      });
      res.end(answer.body ?? '');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  sap.baseUrl = `http://127.0.0.1:${address.port}`;
  sap.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  return sap;
}

interface Line {
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
}

function recorder(): { logger: ILogger; lines: Line[] } {
  const lines: Line[] = [];
  const at = (level: Line['level']) => (message: string) => {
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

const NOT_MODIFIED: Answer = { status: 304, headers: { etag: ETAG } };

function read(admit: boolean, method = 'GET'): IAbapRequestOptions {
  return {
    url: WORK,
    method,
    timeout: 5000,
    headers: { 'If-None-Match': ETAG },
    ...(admit ? { admitNotModified: true } : {}),
  };
}

/** What a request came to: its status, answered or refused. */
async function outcome(
  sent: Promise<{ status: number }>,
): Promise<{ answered?: number; refused?: number | 'no status' }> {
  try {
    return { answered: (await sent).status };
  } catch (error) {
    return { refused: refusalOf(error)?.status ?? 'no status' };
  }
}

describe('admitNotModified over HTTP', () => {
  let sap: Sap;

  beforeEach(async () => {
    sap = await startSap();
  });

  afterEach(async () => {
    await sap.close();
  });

  async function connected(
    credential: IAuthProvider = new BasicAuthProvider('u', 'p'),
    logger: ILogger | null = null,
  ) {
    const transport = new OnPremHttpTransport(() => ({}), logger, {
      client: '100',
      baseUrl: sap.baseUrl,
    });
    const connection = new AdtOnPremConnector(
      { url: sap.baseUrl, authType: 'basic', client: '100' },
      credential,
      transport,
      logger,
    );
    await connection.connect();
    // What connect() sent is not this request's.
    sap.arrivals.length = 0;
    return { connection, transport };
  }

  it('a 304 is the answer under admitNotModified: its headers, an empty body', async () => {
    const { connection } = await connected();
    try {
      sap.work.push(NOT_MODIFIED);
      const response = await connection.makeAdtRequest(read(true));
      assert.strictEqual(response.status, 304);
      assert.strictEqual(response.headers.etag, ETAG);
      assert.strictEqual(response.data, '');
      assert.deepStrictEqual(sap.arrivals, [['GET', WORK, 304]]);
    } finally {
      await connection.disconnect();
    }
  });

  it('a 304 is a refusal without it', async () => {
    const { connection } = await connected();
    try {
      sap.work.push(NOT_MODIFIED);
      await assert.rejects(connection.makeAdtRequest(read(false)), (e) => {
        assert.strictEqual(refusalOf(e)?.status, 304);
        return true;
      });
      assert.deepStrictEqual(sap.arrivals, [['GET', WORK, 304]]);
    } finally {
      await connection.disconnect();
    }
  });

  for (const answer of [
    { status: 401, body: 'Logon failed' },
    { status: 404, body: 'not found' },
    { status: 500, body: 'dump' },
    { status: 302, headers: { location: ELSEWHERE } },
  ] satisfies Answer[]) {
    it(`other statuses keep their verdict under admitNotModified: ${answer.status}`, async () => {
      const seen: unknown[] = [];
      for (const admit of [false, true]) {
        const { connection } = await connected();
        try {
          sap.work.push({ ...answer });
          // A renewed Basic credential is the same one: the resend's answer
          // is the default `200 ok` here, for both runs alike.
          const result = await outcome(connection.makeAdtRequest(read(admit)));
          seen.push({ result, arrivals: [...sap.arrivals] });
        } finally {
          await connection.disconnect();
        }
      }
      assert.deepStrictEqual(seen[1], seen[0]);
    });
  }

  it('under noResend too, a 304 is the answer (noResend admits 2xx and 3xx)', async () => {
    const { connection } = await connected();
    try {
      sap.work.push(NOT_MODIFIED);
      const response = await connection.makeAdtRequest({
        ...read(true),
        noResend: true,
      });
      assert.strictEqual(response.status, 304);
      // noResend's admission is kept: a 307 is the answer, not followed.
      sap.work.push({ status: 307, headers: { location: ELSEWHERE } });
      const redirect = await connection.makeAdtRequest({
        ...read(true),
        noResend: true,
      });
      assert.strictEqual(redirect.status, 307);
    } finally {
      await connection.disconnect();
    }
  });

  it('an admitted 304 writes no error line', async () => {
    const { logger, lines } = recorder();
    const { connection } = await connected(
      new BasicAuthProvider('u', 'p'),
      logger,
    );
    try {
      sap.work.push(NOT_MODIFIED);
      lines.length = 0;
      await connection.makeAdtRequest(read(true));
      assert.deepStrictEqual(
        lines.filter((line) => line.level === 'error'),
        [],
      );
      // Logged as an answer.
      assert.ok(
        lines.some(
          (line) =>
            line.level === 'debug' &&
            line.message.startsWith('ADT[') &&
            line.message.endsWith('] Request succeeded with status 304'),
        ),
        JSON.stringify(lines),
      );

      // The control: the same 304 without the flag is an error line.
      sap.work.push(NOT_MODIFIED);
      lines.length = 0;
      await assert.rejects(connection.makeAdtRequest(read(false)));
      assert.ok(lines.some((line) => line.level === 'error'));
    } finally {
      await connection.disconnect();
    }
  });

  it('the credential-renewal resend is unchanged under the option: one resend, and its 304 is admitted', async () => {
    for (const admit of [true, false]) {
      const provider = stubProvider();
      const { connection } = await connected(provider);
      try {
        sap.work.push({ status: 401, body: 'Logon failed' }, NOT_MODIFIED);
        const result = await outcome(connection.makeAdtRequest(read(admit)));
        assert.deepStrictEqual(
          result,
          admit ? { answered: 304 } : { refused: 304 },
        );
        assert.deepStrictEqual(sap.arrivals, [
          ['GET', WORK, 401],
          ['GET', WORK, 304],
        ]);
        assert.strictEqual(provider.rejections.length, 1);
      } finally {
        await connection.disconnect();
      }
    }
  });

  it('the dead-socket resend is unchanged under the option: one resend, and its 304 is admitted', async () => {
    for (const admit of [true, false]) {
      // A connection each: the request must go out on the socket the
      // connect left idle in the pool.
      const { connection } = await connected();
      try {
        sap.work.push({ status: 0 }, NOT_MODIFIED);
        const result = await outcome(connection.makeAdtRequest(read(admit)));
        assert.deepStrictEqual(
          result,
          admit ? { answered: 304 } : { refused: 304 },
        );
        assert.deepStrictEqual(sap.arrivals, [
          ['GET', WORK, 0],
          ['GET', WORK, 304],
        ]);
      } finally {
        await connection.disconnect();
      }
    }
  });

  it('the CSRF recovery is unchanged under the option: one token fetch, one resend, and its 304 is admitted', async () => {
    for (const admit of [true, false]) {
      const { connection } = await connected();
      try {
        sap.work.push(
          { status: 403, body: 'CSRF token validation failed' },
          NOT_MODIFIED,
        );
        const result = await outcome(connection.makeAdtRequest(read(admit)));
        // Without the flag the resend's 304 is refused, and the recovery
        // answers the original 403, as for any failed resend.
        assert.deepStrictEqual(
          result,
          admit ? { answered: 304 } : { refused: 403 },
        );
        assert.deepStrictEqual(sap.arrivals, [
          ['GET', WORK, 403],
          ['GET', DISCOVERY, 200],
          ['GET', WORK, 304],
        ]);
      } finally {
        await connection.disconnect();
      }
    }
  });
});

describe('admitNotModified over RFC', () => {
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

  /** A conversation answering each call with the next status, no body. */
  function answering(statuses: number[]): RfcConversationFactory {
    return () => {
      let alive = false;
      const conversation: IRfcConversation = {
        get alive() {
          return alive;
        },
        open: async () => {
          alive = true;
        },
        close: async () => {
          alive = false;
        },
        resetServerContext: async () => {},
        call: async () => ({
          RESPONSE: {
            STATUS_LINE: {
              STATUS_CODE: statuses.shift() ?? 200,
              REASON_PHRASE: 'X',
            },
            HEADER_FIELDS: [{ NAME: 'etag', VALUE: ETAG }],
            MESSAGE_BODY: Buffer.alloc(0),
          },
        }),
      };
      return conversation;
    };
  }

  async function connected(statuses: number[], logger: ILogger | null = null) {
    const connection = new AdtOnPremConnector(
      config,
      new BasicAuthProvider('USER', 'PASS'),
      new RfcTransport(answering(statuses), logger),
      logger,
    );
    await connection.connect();
    return connection;
  }

  it('a 304 is the answer under admitNotModified: its headers, an empty body', async () => {
    const connection = await connected([304]);
    try {
      const response = await connection.makeAdtRequest(read(true));
      assert.strictEqual(response.status, 304);
      assert.strictEqual(response.headers.etag, ETAG);
      assert.strictEqual(response.data, '');
    } finally {
      await connection.disconnect();
    }
  });

  it('a 304 is a refusal without it', async () => {
    const connection = await connected([304]);
    try {
      await assert.rejects(connection.makeAdtRequest(read(false)), (e) => {
        assert.strictEqual(refusalOf(e)?.status, 304);
        return true;
      });
    } finally {
      await connection.disconnect();
    }
  });

  for (const status of [401, 404, 500, 302]) {
    it(`other statuses keep their verdict under admitNotModified: ${status}`, async () => {
      const seen: unknown[] = [];
      for (const admit of [false, true]) {
        const connection = await connected([status]);
        try {
          seen.push(await outcome(connection.makeAdtRequest(read(admit))));
        } finally {
          await connection.disconnect();
        }
      }
      assert.deepStrictEqual(seen[1], seen[0]);
      // Over RFC nothing is followed: a 302 is refused, as without the flag.
      if (status === 302) assert.deepStrictEqual(seen[0], { refused: 302 });
    });
  }

  it('an admitted 304 writes no error line', async () => {
    const { logger, lines } = recorder();
    const connection = await connected([304, 304], logger);
    try {
      lines.length = 0;
      await connection.makeAdtRequest(read(true));
      assert.deepStrictEqual(
        lines.filter((line) => line.level === 'error'),
        [],
      );
      lines.length = 0;
      await assert.rejects(connection.makeAdtRequest(read(false)));
      assert.ok(lines.some((line) => line.level === 'error'));
    } finally {
      await connection.disconnect();
    }
  });
});
