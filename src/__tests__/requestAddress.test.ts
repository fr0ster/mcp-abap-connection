/**
 * A request goes only to the system the connection is for.
 *
 * Two real loopback servers: the system the connection was built for, and
 * another one. An address on another origin is refused before the credential is
 * asked for anything, and a redirect to one is not followed: the other server
 * sees no request at all. What is the system's own goes on as before — a path,
 * its own origin written out, the logoff resource its session document links to.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createServer,
  type Agent as HttpAgent,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ISapRfcConfig } from '@mcp-abap-adt/interfaces-auth-sap';
import axios from 'axios';
import { AdtCloudConnector } from '../connection/AdtCloudConnector.js';
import { AdtOnPremConnector } from '../connection/AdtOnPremConnector.js';
import { CloudHttpTransport } from '../connection/CloudHttpTransport.js';
import {
  type HttpClientFactory,
  HttpTransport,
  nodeHttpClient,
} from '../connection/HttpTransport.js';
import { OnPremHttpTransport } from '../connection/OnPremHttpTransport.js';
import { RfcTransport } from '../connection/RfcTransport.js';
import type { ILogger } from '../logger.js';
import { bareLine } from './helpers/exchangeLine.js';
import { RFC_OK_ANSWER, standInFactory } from './helpers/rfcStandIn.js';
import { type SapStub, startSapStub } from './helpers/sapStub.js';
import { stubProvider } from './helpers/stubProvider.js';

const REFUSED = {
  message:
    'The address of the request is not on the system this connection is for; the request was not sent.',
};
const OTHER_CLIENT = {
  message:
    'The system answered with a redirect that changes the sap-client of the request; the redirect was not followed.',
};
const NOT_FOLLOWED = {
  message:
    'The system answered with a redirect that leaves its own address; the redirect was not followed.',
};
const PATH = '/sap/bc/adt/oo/classes/zcl_x';
const SESSIONS = '/sap/bc/adt/core/http/sessions';
const REL = 'http://www.sap.com/adt/categories/core/http/sessions';

let own: SapStub;
let other: SapStub;

beforeEach(async () => {
  own = await startSapStub();
  other = await startSapStub();
});

afterEach(async () => {
  await Promise.all([own.close(), other.close()]);
});

function portOf(stub: SapStub): string {
  return new URL(stub.baseUrl).port;
}

function onPrem(logger: ILogger | null = null) {
  const provider = stubProvider();
  const connection = new AdtOnPremConnector(
    { url: own.baseUrl, authType: 'basic', client: '100' },
    provider,
    new OnPremHttpTransport(undefined, null, {
      client: '100',
      baseUrl: own.baseUrl,
    }),
    logger,
  );
  return { connection, provider };
}

function cloud() {
  const provider = stubProvider();
  const connection = new AdtCloudConnector(
    { url: own.baseUrl, authType: 'jwt' },
    provider,
    new CloudHttpTransport(undefined, null, { baseUrl: own.baseUrl }),
    null,
  );
  return { connection, provider };
}

/** Addresses that are not on `own`, each in a spelling a URL parser accepts or refuses. */
function notOwn(): [string, string][] {
  const there = `127.0.0.1:${portOf(other)}`;
  const here = `127.0.0.1:${portOf(own)}`;
  return [
    ['another port', `http://${there}${PATH}`],
    ['an upper-case scheme', `HTTP://${there}${PATH}`],
    ['a user and a password', `http://u:p@${there}${PATH}`],
    ['the own host as the user part', `http://${here}@${there}${PATH}`],
    ['backslashes', `http:\\\\${there}\\x`],
    ['no slashes after the scheme', `http:${there}${PATH}`],
    ['a leading space', ` http://${there}${PATH}`],
    ['a line break inside', `ht\ntp://${there}${PATH}`],
    ['another scheme of the own host', `https://${here}${PATH}`],
    ['another name of the own host', `http://localhost:${portOf(own)}${PATH}`],
    ['a scheme around the own origin', `blob:http://${here}${PATH}`],
    ['two backslashes and a host', `\\\\${there}\\x`],
    ['no scheme', `${there}${PATH}`],
    ['nothing', ''],
  ];
}

describe('an address on another origin', () => {
  for (const method of ['GET', 'POST'] as const) {
    it(`is refused before the credential is asked or anything is sent (${method})`, async () => {
      const { connection, provider } = onPrem();
      await connection.connect();
      // A mutation would otherwise earn its token first.
      connection.transport.adoptCsrfToken(null);
      const sent = own.requests.length;
      const asked = provider.calls.length;

      for (const [spelling, url] of notOwn()) {
        await assert.rejects(
          connection.makeAdtRequest({
            method,
            url,
            timeout: 0,
            params: { version: 'active' },
          }),
          REFUSED,
          spelling,
        );
      }

      assert.deepStrictEqual(other.requests, []);
      assert.strictEqual(own.requests.length, sent);
      assert.strictEqual(provider.calls.length, asked);

      // The session is untouched: the next request runs in it.
      const answer = await connection.makeAdtRequest({
        method,
        url: PATH,
        timeout: 0,
      });
      assert.strictEqual(answer.status, 200);
      await connection.disconnect();
    });
  }

  it('is refused by a wire used on its own', async () => {
    const transport = new HttpTransport(undefined, null, {
      baseUrl: own.baseUrl,
    });
    for (const [spelling, url] of notOwn()) {
      await assert.rejects(
        transport.send({ method: 'GET', url }),
        REFUSED,
        spelling,
      );
    }
    assert.deepStrictEqual([...own.requests, ...other.requests], []);
  });

  it('writes the one quiet line of a noLog request', async () => {
    const lines: string[] = [];
    const keep = (line: string) => {
      lines.push(bareLine(line));
    };
    const { connection } = onPrem({
      info: keep,
      warn: keep,
      debug: keep,
      error: keep,
    });
    await connection.connect();
    lines.length = 0;

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'GET',
        url: `${other.baseUrl}${PATH}?q=1`,
        timeout: 0,
        noLog: true,
      }),
      REFUSED,
    );

    assert.deepStrictEqual(lines, [`GET ${PATH} → no answer`]);
    await connection.disconnect();
  });
});

describe('an address on the system', () => {
  it('is sent with the credential and the session: a path, or the origin written out', async () => {
    const { connection } = onPrem();
    await connection.connect();

    for (const url of [
      PATH,
      `${own.baseUrl}${PATH}`,
      `HTTP://127.0.0.1:${portOf(own)}${PATH}`,
    ]) {
      const answer = await connection.makeAdtRequest({
        method: 'GET',
        url,
        timeout: 0,
      });
      assert.strictEqual(answer.status, 200);
    }

    const sent = own.sentTo(PATH);
    assert.strictEqual(sent.length, 3);
    for (const request of sent) {
      assert.strictEqual(request.headers.authorization, 'Stub 0');
      assert.ok(request.headers.cookie?.includes('SAP_SESSIONID_STUB_100=S1'));
    }
    await connection.disconnect();
  });

  it('is a path even when it begins like a host: it is put on the system', async () => {
    const transport = new HttpTransport(undefined, null, {
      baseUrl: own.baseUrl,
    });
    const there = `127.0.0.1:${portOf(other)}`;

    await transport.send({ method: 'GET', url: `//${there}/x` });
    await transport.send({ method: 'GET', url: `/\\${there}/x` });

    assert.deepStrictEqual(
      own.requests.map((request) => request.path),
      [`//${there}/x`, `//${there}/x`],
    );
    assert.deepStrictEqual(other.requests, []);
  });

  it('stays the one the system is configured at when an application server is named', async () => {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [
      { status: 200, headers: { 'sap-adt-saplb': 'apphost_SID_00' } },
    ]);

    await connection.makeAdtRequest({ method: 'GET', url: PATH, timeout: 0 });
    await connection.makeAdtRequest({
      method: 'GET',
      url: `${own.baseUrl}${PATH}`,
      timeout: 0,
    });

    assert.strictEqual(own.sentTo(PATH)[1]?.headers.saplb, 'apphost_SID_00');
    await connection.disconnect();
  });
});

describe('a redirect', () => {
  const to = (location: string, status = 302) => ({
    status,
    headers: { location },
  });

  /** A request to `PATH` (its query `asked`, or `params`) redirected to `location`. */
  async function redirectedOnce(
    asked: { query?: string; params?: Record<string, string> },
    location: string,
  ) {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [to(location, 307)]);
    const sent = connection.makeAdtRequest({
      method: 'GET',
      url: `${PATH}${asked.query ?? ''}`,
      ...(asked.params !== undefined ? { params: asked.params } : {}),
      timeout: 0,
    });
    return { connection, sent };
  }

  for (const [name, asked, location] of [
    [
      'a relative Location that changes it',
      { query: '?sap-client=100' },
      '/second?sap-client=200',
    ],
    [
      'a second occurrence of the same value',
      { query: '?sap-client=100' },
      '/second?sap-client=100&sap-client=100',
    ],
    [
      'an encoded name where the request named none',
      {},
      '/second?sap%2Dclient=100',
    ],
    [
      'one moved into the fragment, which is never sent',
      { query: '?sap-client=100' },
      '/second#sap-client=100',
    ],
    [
      'one the request gave through params, removed',
      { params: { 'sap-client': '100' } },
      '/second',
    ],
    [
      'one the request gave through params, changed',
      { params: { 'sap-client': '100' } },
      '/second?sap-client=200',
    ],
  ] as const) {
    it(`that changes the sap-client is not followed: ${name}`, async () => {
      const { connection, sent } = await redirectedOnce(asked, location);

      await assert.rejects(sent, OTHER_CLIENT);

      assert.strictEqual(own.sentTo(PATH).length, 1);
      assert.deepStrictEqual(own.sentTo('/second'), []);
      await connection.disconnect();
    });
  }

  for (const [name, asked, location] of [
    [
      'a relative Location that keeps it',
      { query: '?sap-client=100' },
      '/second?sap-client=100',
    ],
    [
      'one the request gave through params, kept',
      { params: { 'sap-client': '100' } },
      '/second?sap-client=100',
    ],
    [
      'a fragment that looks like one, where the request named none',
      {},
      '/second#?sap-client=200',
    ],
  ] as const) {
    it(`that keeps the sap-client is followed: ${name}`, async () => {
      const { connection, sent } = await redirectedOnce(asked, location);

      assert.strictEqual((await sent).status, 200);

      assert.strictEqual(own.sentTo('/second').length, 1);
      await connection.disconnect();
    });
  }

  it('to another origin is not followed, on the first hop', async () => {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [to(`${other.baseUrl}/x`)]);

    await assert.rejects(
      connection.makeAdtRequest({ method: 'GET', url: PATH, timeout: 0 }),
      NOT_FOLLOWED,
    );

    assert.deepStrictEqual(other.requests, []);
    assert.strictEqual(own.sentTo(PATH).length, 1);
    await connection.disconnect();
  });

  it('to another origin is not followed, on a later hop', async () => {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [to('/second')]);
    own.work('/second', [to(`//127.0.0.1:${portOf(other)}/x`)]);

    await assert.rejects(
      connection.makeAdtRequest({ method: 'GET', url: PATH, timeout: 0 }),
      NOT_FOLLOWED,
    );

    assert.strictEqual(own.sentTo('/second').length, 1);
    assert.deepStrictEqual(other.requests, []);
    await connection.disconnect();
  });

  it('that keeps the method and the body is not followed there either', async () => {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [to(`${other.baseUrl}/x`, 307)]);

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'POST',
        url: PATH,
        timeout: 0,
        data: '<x/>',
      }),
      NOT_FOLLOWED,
    );

    assert.deepStrictEqual(other.requests, []);
    assert.strictEqual(own.sentTo(PATH).length, 1);
    await connection.disconnect();
  });

  it('answering the token fetch is not followed: connect() says why', async () => {
    const { connection } = onPrem();
    own.discovery.push(to(`${other.baseUrl}/x`));

    await assert.rejects(connection.connect(), NOT_FOLLOWED);

    assert.deepStrictEqual(other.requests, []);
  });

  it('answering the cloud preflight is not followed', async () => {
    const { connection } = cloud();
    own.work(SESSIONS, [to(`${other.baseUrl}${SESSIONS}`)]);

    await connection.connect();
    await connection.disconnect();

    assert.deepStrictEqual(other.requests, []);
  });

  it('on the system is followed, with the credential and the session', async () => {
    const { connection } = onPrem();
    await connection.connect();
    own.work(PATH, [to('/second')]);
    own.work('/second', [to(`${own.baseUrl}/third`)]);

    const answer = await connection.makeAdtRequest({
      method: 'GET',
      url: PATH,
      timeout: 0,
    });

    assert.strictEqual(answer.status, 200);
    const third = own.sentTo('/third')[0];
    assert.strictEqual(third?.headers.authorization, 'Stub 0');
    assert.ok(third?.headers.cookie?.includes('SAP_SESSIONID_STUB_100=S1'));
    await connection.disconnect();
  });

  it('answering the resend after a dead pooled socket is not followed', async () => {
    const seen: string[] = [];
    const answers = ['ok', 'drop', 'redirect'];
    const system: Server = createServer((req: IncomingMessage, res) => {
      seen.push(req.url ?? '');
      const answer = answers.shift();
      if (answer === 'drop') {
        req.socket.destroy();
        return;
      }
      if (answer === 'redirect') {
        res.writeHead(302, { location: `${other.baseUrl}/x` });
      }
      res.end();
    });
    await new Promise<void>((resolve) =>
      system.listen(0, '127.0.0.1', resolve),
    );
    try {
      const address = system.address();
      assert.ok(address !== null && typeof address === 'object');
      const transport = new HttpTransport(undefined, null, {
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
      await transport.send({ method: 'GET', url: '/first' });

      await assert.rejects(
        transport.send({ method: 'GET', url: '/second' }),
        NOT_FOLLOWED,
      );

      assert.deepStrictEqual(seen, ['/first', '/second', '/second']);
      assert.deepStrictEqual(other.requests, []);
    } finally {
      await new Promise<void>((resolve) => {
        system.close(() => resolve());
        system.closeAllConnections();
      });
    }
  });
});

/**
 * The host names and default ports of a real landscape on loopback servers:
 * each `scheme//host:port` a test names is connected to the server it stands
 * for, under the wire's own agents and the client's own redirect handling.
 */
describe('a redirect between the addresses of a landscape', () => {
  const tls = join(__dirname, 'fixtures', 'tls');
  const open: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      open.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    );
  });

  async function listening(server: Server): Promise<number> {
    open.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    return address.port;
  }

  /** Both agents, connected to the port a landscape address stands for. */
  function clientOf(ports: Map<string, number>): HttpClientFactory {
    const route = (agent: HttpAgent, scheme: string) => {
      const connect = agent.createConnection;
      agent.createConnection = function createConnection(options, callback) {
        const port = ports.get(`${scheme}//${options.host}:${options.port}`);
        assert.ok(port !== undefined, 'an address of the landscape');
        return connect.call(
          this,
          { ...options, host: '127.0.0.1', port },
          callback,
        );
      };
    };
    return {
      ...nodeHttpClient,
      create: (agents) => {
        route(agents.httpAgent, 'http:');
        route(agents.httpsAgent, 'https:');
        return nodeHttpClient.create(agents);
      },
    };
  }

  function addressKey(address: string): string {
    const url = new URL(address);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${url.protocol}//${url.hostname}:${port}`;
  }

  /**
   * A system configured at `from` that redirects every request to the same
   * path at `to`, where the second one answers — with `back`, by redirecting
   * to `back` in turn.
   */
  async function landscape(
    from: string,
    to: string,
    status: number,
    back?: string,
    /** Where the redirect sends a request to, by the path and query it had. */
    target: (url: string) => string = (url) => url,
  ) {
    const first: string[] = [];
    /** The headers of each request the redirecting system got. */
    const firstHeaders: IncomingHttpHeaders[] = [];
    const second: { method: string; headers: IncomingHttpHeaders }[] = [];
    const redirecting = (req: IncomingMessage, res: ServerResponse) => {
      first.push(req.url ?? '');
      firstHeaders.push(req.headers);
      req.resume();
      res
        .writeHead(status, { location: `${to}${target(req.url ?? '')}` })
        .end();
    };
    const answering = (req: IncomingMessage, res: ServerResponse) => {
      second.push({ method: req.method ?? '', headers: req.headers });
      req.resume();
      if (back !== undefined) {
        res.writeHead(status, { location: `${back}${req.url}` }).end();
        return;
      }
      res
        .writeHead(200, {
          'x-csrf-token': 'TOKEN',
          'set-cookie': ['SAP_SESSIONID_STUB_100=S1; Path=/'],
        })
        .end();
    };
    const pair = {
      cert: readFileSync(join(tls, 'server.crt')),
      key: readFileSync(join(tls, 'server.key')),
    };
    const serve = (
      address: string,
      handler: (req: IncomingMessage, res: ServerResponse) => void,
    ) =>
      listening(
        address.startsWith('https:')
          ? createHttpsServer(pair, handler)
          : createServer(handler),
      );
    const ports = new Map([
      [addressKey(from), await serve(from, redirecting)],
      [addressKey(to), await serve(to, answering)],
    ]);
    const connection = new AdtOnPremConnector(
      { url: from, authType: 'basic', client: '100' },
      stubProvider(),
      new OnPremHttpTransport(() => ({ rejectUnauthorized: false }), null, {
        client: '100',
        baseUrl: from,
        // The logoff is not this block's subject: it goes nowhere.
        httpClient: {
          ...clientOf(ports),
          logoffRequest: (options, onResponse) =>
            nodeHttpClient.logoffRequest(
              {
                ...options,
                hostname: '127.0.0.1',
                port: ports.get(addressKey(from)),
              },
              onResponse,
            ),
        },
      }),
      null,
    );
    return { connection, first, firstHeaders, second };
  }

  for (const [name, from, to] of [
    ['the default ports', 'http://sap.test', 'https://sap.test'],
    ['one port for both', 'http://sap.test:8000', 'https://sap.test:8000'],
    ['a subdomain, over http', 'http://sap.test', 'http://app.sap.test'],
    ['a subdomain, over https', 'http://sap.test', 'https://app.sap.test'],
    [
      'a subdomain, one port',
      'http://sap.test:8000',
      'http://app.sap.test:8000',
    ],
  ] as const) {
    it(`is followed with the credential and the session: ${name}`, async () => {
      const { connection, firstHeaders, second } = await landscape(
        from,
        to,
        307,
      );
      await connection.connect();

      const answer = await connection.makeAdtRequest({
        method: 'POST',
        url: PATH,
        timeout: 0,
        data: '<x/>',
      });

      assert.strictEqual(answer.status, 200);
      const sent = second[second.length - 1];
      assert.strictEqual(sent?.method, 'POST');
      assert.strictEqual(sent?.headers.authorization, 'Stub 0');
      assert.strictEqual(sent?.headers['x-csrf-token'], 'TOKEN');
      // Exactly the cookies the first hop sent: the session and the client,
      // nothing added.
      const cookies =
        'SAP_SESSIONID_STUB_100=S1; sap-usercontext=sap-client=100';
      assert.strictEqual(
        firstHeaders[firstHeaders.length - 1]?.cookie,
        cookies,
      );
      assert.strictEqual(sent?.headers.cookie, cookies);
      await connection.disconnect();
    });
  }

  for (const [name, asked, redirected] of [
    ['changed', '?sap-client=100', '?sap-client=200'],
    ['added where the request had none', '', '?sap-client=100'],
    ['removed', '?sap-client=100', ''],
    ['changed in its list form', '?sap-client=100', '?SAP-Client[]=200'],
  ] as const) {
    it(`is not followed when the hop's sap-client is ${name}`, async () => {
      const { connection, first, second } = await landscape(
        'http://sap.test',
        'http://app.sap.test',
        307,
        undefined,
        (url) =>
          url.startsWith(PATH) ? `${url.split('?')[0]}${redirected}` : url,
      );
      await connection.connect();
      const before = second.length;

      await assert.rejects(
        connection.makeAdtRequest({
          method: 'GET',
          url: `${PATH}${asked}`,
          timeout: 0,
        }),
        OTHER_CLIENT,
      );

      assert.strictEqual(first[first.length - 1], `${PATH}${asked}`);
      assert.strictEqual(second.length, before);
      await connection.disconnect();
    });
  }

  it("is followed when the hop keeps the request's sap-client", async () => {
    const { connection, second } = await landscape(
      'http://sap.test',
      'http://app.sap.test',
      307,
    );
    await connection.connect();

    const answer = await connection.makeAdtRequest({
      method: 'GET',
      url: `${PATH}?sap-client=100`,
      timeout: 0,
    });

    assert.strictEqual(answer.status, 200);
    assert.ok(second.some((hop) => hop.method === 'GET'));
    await connection.disconnect();
  });

  it('carries the credential the first hop sent, not the first spelling the request held', async () => {
    const { connection, firstHeaders, second } = await landscape(
      'http://sap.test',
      'http://app.sap.test',
      307,
    );
    await connection.connect();

    // The caller's `authorization` and the provider's `Authorization`: the
    // client sends one of them, and the hop must carry that one.
    await connection.makeAdtRequest({
      method: 'POST',
      url: PATH,
      timeout: 0,
      data: '<x/>',
      headers: { authorization: 'caller' },
    });

    const sentFirst = firstHeaders[firstHeaders.length - 1]?.authorization;
    assert.ok(sentFirst !== undefined);
    assert.strictEqual(
      second[second.length - 1]?.headers.authorization,
      sentFirst,
    );
    await connection.disconnect();
  });

  it("carries no credential the first hop did not send as a header: the URL's userinfo", async () => {
    // axios sends the userinfo as Basic, takes the request's Authorization
    // off, and restores the Basic on a same-origin hop only.
    const { connection, firstHeaders, second } = await landscape(
      'http://user:secret@sap.test',
      'http://app.sap.test',
      307,
    );
    await connection.connect();

    await connection.makeAdtRequest({
      method: 'POST',
      url: PATH,
      timeout: 0,
      data: '<x/>',
    });

    assert.strictEqual(
      firstHeaders[firstHeaders.length - 1]?.authorization,
      `Basic ${Buffer.from('user:secret').toString('base64')}`,
    );
    assert.strictEqual(
      second[second.length - 1]?.headers.authorization,
      undefined,
    );
    await connection.disconnect();
  });

  for (const [name, from, to] of [
    ['https to http', 'https://sap.test', 'http://sap.test'],
    [
      'another port over https',
      'http://sap.test:8000',
      'https://sap.test:44300',
    ],
    [
      'https on its default port from another',
      'http://sap.test:8000',
      'https://sap.test',
    ],
    ['another port', 'http://sap.test:8000', 'http://sap.test:8001'],
    ['another host', 'http://ms.test:8100', 'http://app.test:8000'],
    [
      'a subdomain on another port',
      'http://sap.test:8100',
      'http://app.sap.test:8000',
    ],
    [
      'a host name that only ends alike',
      'http://sap.test',
      'http://othersap.test',
    ],
    [
      'a host name that only ends alike, over https',
      'http://sap.test',
      'https://othersap.test',
    ],
    ['the parent domain', 'http://app.sap.test', 'http://sap.test'],
    [
      'an IP address that only ends alike',
      'http://10.0.0.1',
      'http://110.0.0.1',
    ],
    ['another host over https', 'http://ms.test', 'https://app.test'],
  ] as const) {
    it(`is not followed: ${name}`, async () => {
      const { connection, first, second } = await landscape(from, to, 302);

      await assert.rejects(connection.connect(), NOT_FOLLOWED);

      assert.strictEqual(first.length, 1);
      assert.strictEqual(second.length, 0);
    });
  }

  it('from http to https served on one port is followed when that port is 443', async () => {
    const { connection, second } = await landscape(
      'http://sap.test:443',
      'https://sap.test:443',
      302,
    );

    await connection.connect();

    assert.strictEqual(second.length, 1);
    await connection.disconnect();
  });

  it('is not followed to a name in front of an IP address: it has no subdomain', async () => {
    own.discovery.push({
      status: 302,
      headers: { location: `http://app.127.0.0.1:${portOf(own)}/x` },
    });
    const { connection } = onPrem();

    await assert.rejects(connection.connect());

    assert.strictEqual(own.requests.length, 1);
  });

  it('is not followed on from a subdomain to its parent', async () => {
    const { connection, first, second } = await landscape(
      'http://sap.test',
      'http://app.sap.test',
      302,
      'http://sap.test',
    );

    await assert.rejects(connection.connect(), NOT_FOLLOWED);

    assert.strictEqual(first.length, 1);
    assert.strictEqual(second.length, 1);
  });

  it('is not followed back down to http after it went up to https', async () => {
    const { connection, first, second } = await landscape(
      'http://sap.test',
      'https://sap.test',
      302,
      'http://sap.test',
    );

    await assert.rejects(connection.connect(), NOT_FOLLOWED);

    assert.strictEqual(first.length, 1);
    assert.strictEqual(second.length, 1);
  });
});

describe('the logoff resource the cloud session document links to', () => {
  it('may lie on another host: the logoff goes there, a request of the caller does not', async () => {
    const { connection } = cloud();
    const logoff = `${other.baseUrl}/sap/public/bc/icf/logoff`;
    own.work(SESSIONS, [
      {
        status: 200,
        body:
          `<session><link rel="${REL}/securitysession" href="${other.baseUrl}${SESSIONS}/1"/>` +
          `<link rel="${REL}/logoff" href="${logoff}"/></session>`,
        headers: { 'set-cookie': ['SAP_SESSIONID_STUB_100=P1; Path=/'] },
      },
    ]);
    own.sessions.add('P1');
    await connection.connect();

    await assert.rejects(
      connection.makeAdtRequest({ method: 'GET', url: logoff, timeout: 0 }),
      REFUSED,
    );
    assert.strictEqual(other.requests.length, 0);

    await connection.disconnect();
    await connection.flushGoodbye();

    assert.deepStrictEqual(
      other.requests.map((request) => request.path),
      ['/sap/public/bc/icf/logoff'],
    );
    const goodbye = other.requests[0];
    assert.ok(goodbye?.headers.cookie?.includes('SAP_SESSIONID_STUB_100=P1'));
    assert.strictEqual(goodbye?.headers.authorization, undefined);
  });
});

describe('the logoff', () => {
  it('follows no redirect, whether or not its write is watched', async () => {
    for (const written of [undefined, () => {}]) {
      const transport = new OnPremHttpTransport(undefined, null, {
        baseUrl: own.baseUrl,
      });
      transport.ingest({ 'set-cookie': ['SAP_SESSIONID_STUB_100=S1'] });
      own.requests.length = 0;
      own.work('/sap/public/bc/icf/logoff', [
        { status: 302, headers: { location: '/second' } },
      ]);

      await transport.close(
        {
          authorize: async () => {},
          logon: async () => {},
          observe: () => {},
        },
        written,
      );

      assert.deepStrictEqual(
        own.requests.map((request) => request.path),
        ['/sap/public/bc/icf/logoff'],
      );
    }
  });

  it('of a system reached over https does not use an http link: the platform logoff is sent', async () => {
    const paths: string[] = [];
    const fixtures = join(__dirname, 'fixtures', 'tls');
    const system = createHttpsServer(
      {
        cert: readFileSync(join(fixtures, 'server.crt')),
        key: readFileSync(join(fixtures, 'server.key')),
      },
      (req, res) => {
        paths.push((req.url ?? '').split('?')[0] ?? '');
        res.writeHead(200, {
          'x-csrf-token': 'TOKEN',
          'set-cookie': ['SAP_SESSIONID_STUB_100=P1; Path=/'],
        });
        res.end(
          `<session><link rel="${REL}/securitysession" href="${SESSIONS}/1"/>` +
            `<link rel="${REL}/logoff" href="${other.baseUrl}/logoff"/></session>`,
        );
      },
    );
    await new Promise<void>((resolve) =>
      system.listen(0, '127.0.0.1', resolve),
    );
    try {
      const address = system.address();
      assert.ok(address !== null && typeof address === 'object');
      const url = `https://127.0.0.1:${address.port}`;
      const connection = new AdtCloudConnector(
        { url, authType: 'jwt' },
        stubProvider(),
        new CloudHttpTransport(() => ({ rejectUnauthorized: false }), null, {
          baseUrl: url,
        }),
        null,
      );
      await connection.connect();
      await connection.disconnect();
      await connection.flushGoodbye();

      assert.strictEqual(paths[paths.length - 1], '/sap/public/bc/icf/logoff');
      assert.deepStrictEqual(other.requests, []);
    } finally {
      await new Promise<void>((resolve) => {
        system.close(() => resolve());
        system.closeAllConnections();
      });
    }
  });
});

describe('a client the consumer built', () => {
  it('with a base URL of its own does not move the address', async () => {
    for (const allowAbsoluteUrls of [true, false]) {
      own.requests.length = 0;
      const transport = new HttpTransport(undefined, null, {
        baseUrl: own.baseUrl,
        httpClient: {
          ...nodeHttpClient,
          create: (agents) =>
            axios.create({
              ...agents,
              baseURL: other.baseUrl,
              allowAbsoluteUrls,
            }),
        },
      });

      for (const url of [
        PATH,
        `${own.baseUrl}${PATH}`,
        `http:127.0.0.1:${portOf(own)}${PATH}`,
      ]) {
        await transport.send({ method: 'GET', url, params: { a: 'b' } });
      }

      assert.strictEqual(own.sentTo(PATH).length, 3);
      assert.strictEqual(other.requests.length, 0);
    }
  });

  it('whose redirect names no address as text is not followed', async () => {
    const transport = new HttpTransport(undefined, null, {
      baseUrl: own.baseUrl,
      httpClient: {
        ...nodeHttpClient,
        create: () =>
          axios.create({
            adapter: async (config) => {
              config.beforeRedirect?.(
                { href: new URL(own.baseUrl) },
                { headers: {}, statusCode: 302 },
                { headers: {}, url: own.baseUrl, method: 'GET' },
              );
              return {
                data: '',
                status: 200,
                statusText: 'OK',
                headers: {},
                config,
              };
            },
          }),
      },
    });

    await assert.rejects(
      transport.send({ method: 'GET', url: PATH }),
      NOT_FOLLOWED,
    );
  });
});

describe('an absolute address over RFC', () => {
  it('is refused before the credential is asked for the request or a call is made', async () => {
    const config: ISapRfcConfig = {
      connectionType: 'rfc',
      ashost: 'h',
      sysnr: '00',
      client: '100',
      language: 'EN',
      authType: 'basic',
    };
    const provider = stubProvider();
    const { factory, made } = standInFactory([], true);
    const connection = new AdtOnPremConnector(
      config,
      provider,
      new RfcTransport(factory),
      null,
    );
    await connection.connect();
    const asked = provider.calls.length;
    const calls = () => made.reduce((sum, one) => sum + one.calls, 0);
    const before = calls();

    await assert.rejects(
      connection.makeAdtRequest({
        method: 'GET',
        url: `${own.baseUrl}${PATH}`,
        timeout: 0,
      }),
      {
        message:
          'A request over RFC names a path that starts with "/"; the request was not sent.',
      },
    );
    assert.strictEqual(provider.calls.length, asked);
    assert.strictEqual(calls(), before);

    const answer = await connection.makeAdtRequest({
      method: 'GET',
      url: PATH,
      timeout: 0,
    });
    assert.strictEqual(answer.status, 200);
    await connection.disconnect();
  });

  it('is refused by a wire used on its own', async () => {
    const { factory, made } = standInFactory([], true);
    const transport = new RfcTransport(factory);
    await transport.open();

    for (const url of [
      `${own.baseUrl}${PATH}`,
      'http://sap.test:99999/x',
      'http://[::1/x',
      'https://',
      'sap/bc/adt/x',
      '',
    ]) {
      await assert.rejects(
        transport.send({ method: 'GET', url }),
        /names a path that starts with "\/"/,
        url,
      );
    }
    assert.strictEqual(made[0]?.calls, 0);
  });

  it('is not sent when the request is changed after it was checked', async () => {
    const uris: unknown[] = [];
    const request = { method: 'GET', url: PATH };
    const transport = new RfcTransport(() => ({
      alive: true,
      // Every conversation after the session's opens for the request below.
      open: async () => {
        request.url = `${other.baseUrl}${PATH}`;
      },
      close: async () => {},
      call: async (_name: string, params: Record<string, unknown>) => {
        uris.push(params);
        return RFC_OK_ANSWER;
      },
    }));
    await transport.open();
    request.url = PATH;

    await transport.send(request);

    assert.strictEqual(uris.length, 1);
    assert.ok(JSON.stringify(uris[0]).includes(`"URI":"${PATH}"`));
  });
});
