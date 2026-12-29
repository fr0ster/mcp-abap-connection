/**
 * A request that outlives its session must not act on the next one.
 *
 * Removing the teardown's wait made this ordinary: a request issued before a
 * `disconnect()` can settle after a later `connect()` has established a fresh
 * session. Fencing the response headers alone is not enough — everything on the
 * error path acts on the CONNECTION, not on the request, and each of these three
 * shapes reaches a different part of it.
 *
 * No SAP: a local stub, and the request is held open until the test says so.
 */

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { IAuthProvider } from '@mcp-abap-adt/interfaces-auth';
import type { SapHttpConfig } from '../../config/sapConfig.js';
import type { AdtOnPremConnector } from '../../connection/AdtOnPremConnector.js';
import type { OnPremHttpTransport } from '../../connection/OnPremHttpTransport.js';
import type { ILogger } from '../../logger.js';
import { bareLine, decodedIds, idsOf } from '../helpers/exchangeLine.js';
import { onPrem } from '../helpers/onPrem.js';

interface Stub {
  baseUrl: string;
  sessions: string[];
  /** Status the held /work request answers with once released. */
  workStatus: number;
  /** Body for that answer — a CSRF complaint or a dead-session message. */
  workBody: string;
  workHeaders: Record<string, string>;
  /** The `sap-adt-request-id` of each /work request, in order. */
  workRequestIds: string[];
  close(): Promise<void>;
}

async function startStub(): Promise<Stub> {
  const sessions: string[] = [];
  const workRequestIds: string[] = [];
  const stub = {
    workStatus: 200,
    workBody: '',
    workHeaders: {},
  };
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url.includes('/discovery')) {
      const id = `S${sessions.length + 1}`;
      sessions.push(id);
      res.writeHead(200, {
        'content-type': 'application/atomsvc+xml',
        'x-csrf-token': `TOKEN-${id}`,
        'set-cookie': [`SAP_SESSIONID_STUB_100=${id}; Path=/`],
      });
      res.end('<service/>');
      return;
    }
    if (url.startsWith('/sap/bc/adt/work')) {
      workRequestIds.push(String(req.headers['sap-adt-request-id']));
    }
    res.writeHead(stub.workStatus, {
      'content-type': 'text/plain',
      ...stub.workHeaders,
    });
    res.end(stub.workBody);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no bind');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    sessions,
    workRequestIds,
    get workStatus() {
      return stub.workStatus;
    },
    set workStatus(v: number) {
      stub.workStatus = v;
    },
    get workBody() {
      return stub.workBody;
    },
    set workBody(v: string) {
      stub.workBody = v;
    },
    get workHeaders() {
      return stub.workHeaders;
    },
    set workHeaders(v: Record<string, string>) {
      stub.workHeaders = v;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
}

const configFor = (baseUrl: string): SapHttpConfig => ({
  url: baseUrl,
  client: '100',
  authType: 'basic',
  username: 'STUB',
  password: 'STUB',
});

/** Holds any /work request until the returned release() is called. */
function holdWork(
  conn: AdtOnPremConnector<IAuthProvider, OnPremHttpTransport>,
) {
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const wire = conn.transport;
  const realSend = wire.send.bind(wire);
  wire.send = async (cfg) => {
    if (cfg.url.includes('/work')) await held;
    return realSend(cfg);
  };
  return release;
}

describe('a request that settles after its session was replaced', () => {
  let stub: Stub;

  beforeEach(async () => {
    stub = await startStub();
  });

  afterEach(async () => {
    await stub.close();
  });

  /**
   * Sets up the ordering: request issued on S1, held; the session ends
   * (`disconnect()` — the instance is spent, so no next session can share it);
   * then the request is let go and answers with `status`. Nothing it meets may
   * act on the connection: no teardown raised, no token fetched, no resend.
   */
  async function staleRequest(
    status: number,
    body: string,
    method = 'GET',
    quiet?: { logger: ILogger; released: () => void; noLog?: false },
  ) {
    const conn = onPrem(configFor(stub.baseUrl), quiet?.logger ?? null);
    await conn.connect();

    const release = holdWork(conn);
    const inFlight = conn
      .makeAdtRequest({
        url:
          quiet && quiet.noLog === undefined
            ? '/sap/bc/adt/work?secret=QCANARY'
            : '/sap/bc/adt/work',
        method,
        timeout: 5000,
        ...(method === 'GET' ? {} : { data: 'x' }),
        ...(quiet && quiet.noLog === undefined ? { noLog: true } : {}),
      })
      .catch((e) => e);

    await new Promise((r) => setTimeout(r, 10));
    await conn.disconnect();
    assert.deepStrictEqual(stub.sessions, ['S1']);
    // The logoff's answer is the session's, not the request's: waited for
    // before anything is recorded, so its line cannot land among the request's.
    if (quiet) await conn.flushGoodbye();

    stub.workStatus = status;
    stub.workBody = body;
    quiet?.released();
    release();
    await inFlight;
    return conn;
  }

  it('with noLog, a late successful answer writes the quiet line alone', async () => {
    const lines: { message: string; meta: unknown }[] = [];
    // The connection id each line's prefix names.
    const prefixes: ReturnType<typeof decodedIds>[] = [];
    let recording = false;
    const record = (message: string, meta?: unknown) => {
      if (!recording) return;
      lines.push({ message: bareLine(message), meta });
      prefixes.push(decodedIds(message));
    };
    const logger: ILogger = {
      info: record,
      warn: record,
      error: record,
      debug: record,
    };
    const conn = await staleRequest(200, 'late ACANARY', 'GET', {
      logger,
      released: () => {
        recording = true;
      },
    });
    // The ids the request was sent with.
    assert.deepStrictEqual(prefixes, [
      {
        connection: [conn.getSessionId()],
        request: [stub.workRequestIds[0]],
      },
    ]);
    const bytes = Buffer.byteLength('late ACANARY');
    assert.deepStrictEqual(lines, [
      {
        message: `GET /sap/bc/adt/work → 200 (${bytes} bytes)`,
        meta: { method: 'GET', path: '/sap/bc/adt/work', status: 200, bytes },
      },
    ]);
  });

  it('with noLog, the fenced request writes the quiet line alone', async () => {
    const lines: { message: string; meta: unknown }[] = [];
    // The connection id each line's prefix names.
    const prefixes: ReturnType<typeof decodedIds>[] = [];
    let recording = false;
    const record = (message: string, meta?: unknown) => {
      if (!recording) return;
      lines.push({ message: bareLine(message), meta });
      prefixes.push(decodedIds(message));
    };
    const logger: ILogger = {
      info: record,
      warn: record,
      error: record,
      debug: record,
    };
    const conn = await staleRequest(
      403,
      'CSRF token validation failed ACANARY',
      'PUT',
      {
        logger,
        released: () => {
          recording = true;
        },
      },
    );
    // The ids the request was sent with.
    assert.deepStrictEqual(prefixes, [
      {
        connection: [conn.getSessionId()],
        request: [stub.workRequestIds[0]],
      },
    ]);
    const bytes = Buffer.byteLength('CSRF token validation failed ACANARY');
    assert.deepStrictEqual(lines, [
      {
        message: `PUT /sap/bc/adt/work → 403 (${bytes} bytes)`,
        meta: {
          method: 'PUT',
          path: '/sap/bc/adt/work',
          status: 403,
          bytes,
        },
      },
    ]);
  });

  it('a late answer is fenced on a line with the ids of its request', async () => {
    const lines: string[] = [];
    let recording = false;
    const record = (message: string) => {
      lines.push(message);
    };
    const logger: ILogger = {
      info: record,
      warn: record,
      error: record,
      debug: (message: string) => {
        if (recording || message.includes('Executing GET')) record(message);
      },
    };
    await staleRequest(200, 'late', 'GET', {
      logger,
      released: () => {
        recording = true;
      },
      noLog: false,
    });
    const executing = lines.find((line) =>
      bareLine(line).startsWith('Executing GET request to: /sap/bc/adt/work'),
    );
    const fenced = lines.find((line) =>
      bareLine(line).startsWith('Ignoring a response from a previous session'),
    );
    assert.ok(executing !== undefined, JSON.stringify(lines));
    assert.ok(fenced !== undefined, JSON.stringify(lines));
    assert.strictEqual(idsOf(fenced), idsOf(executing));
  });

  // The identity comparison cannot see this one: the cookie is unchanged, so
  // only the state can tell — and the session it would declare lost is one
  // already ended, which is no longer anybody's problem.
  it('does not act on a dead-session answer from an ended session', async () => {
    const conn = await staleRequest(400, 'Session not found');

    assert.strictEqual(conn.isConnected(), false);
    assert.strictEqual(conn.getSessionIdentity(), null);
    assert.deepStrictEqual(stub.sessions, ['S1']);
  });

  // The 403 path calls invalidateSession(), fetches a token and RETRIES. On a
  // stale request that means clearing the live session's state and re-issuing
  // its work inside it.
  it('does not invalidate or refetch on a late CSRF complaint', async () => {
    const conn = await staleRequest(403, 'CSRF token validation failed', 'PUT');

    assert.strictEqual(conn.isConnected(), false);
    // Exactly the one the connect made: no second /discovery, so nothing went
    // looking for a fresh token after the session ended.
    assert.deepStrictEqual(stub.sessions, ['S1']);
    assert.strictEqual(conn.getSessionIdentity(), null);
  });

  // The worst of the three: a mutation from a dead session replayed inside the
  // live one. The retry would go out on the CURRENT axios instance, with the
  // current cookies, and the server would see a legitimate-looking write.
  it('does not replay a stale mutation after its session ended', async () => {
    const conn = await staleRequest(401, 'unauthorized', 'PUT');

    assert.strictEqual(conn.isConnected(), false);
    assert.deepStrictEqual(stub.sessions, ['S1']);
  });
});
