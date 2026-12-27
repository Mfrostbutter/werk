import {isIP} from 'node:net';

import {McpSecretName} from '@n8n-werk/protocol';

/** How the app reaches one Infisical project. Read-only: nothing is ever written there. */
export interface InfisicalConfig {
  siteUrl: string;
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: string;
  /** Folders to read, in order of precedence. */
  paths: string[];
  /** Whether each path's subfolders are read too. */
  recursive: boolean;
  refreshMinutes: number;
}

export const INFISICAL_DEFAULT_REFRESH_MINUTES = 5;
const INFISICAL_MIN_REFRESH_MINUTES = 1;
const INFISICAL_MAX_REFRESH_MINUTES = 1440;

const REQUEST_TIMEOUT_MS = 10_000;
/** Log in again this long before the token would expire. */
const TOKEN_MARGIN_MS = 30_000;

/** What one read of every path found. Values stay in `values`; the rest is safe to show. */
export interface InfisicalSnapshot {
  values: Map<string, string>;
  /** Names found under more than one path; the earlier path's value is used. */
  conflicts: string[];
  /** How many keys were left out because their name can't be written as `${NAME}`. */
  skipped: number;
}

/** What the source reports about itself. Never holds a value. */
export interface InfisicalSourceStatus {
  secretCount: number;
  /** When values were last read successfully, in epoch milliseconds. */
  lastRefreshAt: number | null;
  lastError: string | null;
  conflicts: string[];
  skipped: number;
}

export interface InfisicalSourceOptions {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** Told the names whose value changed, appeared or disappeared. */
  onChange?: (names: string[]) => void;
  /** Told after every refresh, whether it worked or not. */
  onRefresh?: () => void;
}

const PRIVATE_SUFFIXES = ['.local', '.lan', '.internal', '.localhost'];

function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || PRIVATE_SUFFIXES.some(s => host.endsWith(s)))
    return true;

  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number) as [number, number];

    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  if (isIP(host) === 6) {
    if (host === '::1') return true;
    const first = parseInt(host.split(':')[0] || '0', 16);

    // fc00::/7
    return (first & 0xfe00) === 0xfc00;
  }

  return false;
}

/** The site URL without a trailing slash. Throws unless it is https, or http on a loopback or private address. */
export function checkInfisicalSiteUrl(value: string): string {
  const url = URL.parse(value.trim());
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    throw new Error(
      'Enter the Infisical site URL, starting with https://, such as https://secrets.example.com.',
    );
  if (url.username || url.password || url.search || url.hash)
    throw new Error(
      'The Infisical site URL can only hold an address, with no sign-in, query or fragment.',
    );
  if (url.protocol === 'http:' && !privateHost(url.hostname))
    throw new Error(
      'The Infisical site URL must use https. Plain http is only allowed for this computer or a private network address.',
    );

  return (url.origin + url.pathname).replace(/\/+$/, '');
}

function cleanPath(value: string): string {
  const path = `/${value.trim()}`.replace(/\/+/g, '/');

  return path.length > 1 ? path.replace(/\/$/, '') : path;
}

/** A config with the URL checked, paths tidied and the interval within its limits. Throws when a field is missing. */
export function normalizeInfisicalConfig(
  config: InfisicalConfig,
): InfisicalConfig {
  const siteUrl = checkInfisicalSiteUrl(config.siteUrl);
  const required = {
    'client ID': config.clientId,
    'client secret': config.clientSecret,
    'project ID': config.projectId,
    environment: config.environment,
  };

  for (const [label, value] of Object.entries(required))
    if (!value.trim()) throw new Error(`Enter the Infisical ${label}.`);

  const paths = [
    ...new Set(config.paths.filter(p => p.trim()).map(p => cleanPath(p))),
  ];

  const minutes = Number.isFinite(config.refreshMinutes)
    ? Math.round(config.refreshMinutes)
    : INFISICAL_DEFAULT_REFRESH_MINUTES;

  return {
    siteUrl,
    clientId: config.clientId.trim(),
    clientSecret: config.clientSecret,
    projectId: config.projectId.trim(),
    environment: config.environment.trim(),
    paths: paths.length > 0 ? paths : ['/'],
    recursive: Boolean(config.recursive),
    refreshMinutes: Math.min(
      INFISICAL_MAX_REFRESH_MINUTES,
      Math.max(INFISICAL_MIN_REFRESH_MINUTES, minutes),
    ),
  };
}

/** A failed call, described by its status only. The response body is never read into it. */
class InfisicalHttpError extends Error {
  constructor(
    readonly status: number,
    what: string,
  ) {
    super(`Infisical ${what} failed: ${describeStatus(status)}`);
    this.name = 'InfisicalHttpError';
  }
}

function describeStatus(status: number): string {
  switch (status) {
    case 400:
    case 422:
      return `the request was rejected (HTTP ${status}). Check the project ID, environment and paths.`;
    case 401:
      return 'the client ID or client secret was not accepted (HTTP 401).';
    case 403:
      return 'this machine identity is not allowed to read there (HTTP 403).';
    case 404:
      return 'not found (HTTP 404). Check the site URL, project ID, environment and paths.';
    case 429:
      return 'too many requests (HTTP 429).';
    default:
      return `HTTP ${status}.`;
  }
}

interface SecretItem {
  secretKey: string;
  secretValue: string;
}

function secretItems(list: unknown): SecretItem[] {
  if (!Array.isArray(list)) return [];

  return list.filter(
    (s): s is SecretItem =>
      typeof s === 'object' &&
      s !== null &&
      typeof (s as SecretItem).secretKey === 'string' &&
      typeof (s as SecretItem).secretValue === 'string',
  );
}

/**
 * Reads `${NAME}` values from one Infisical project with a machine identity (Universal Auth). Values and the access
 * token are kept in memory only.
 */
export class InfisicalSource {
  readonly config: InfisicalConfig;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly onChange?: (names: string[]) => void;
  private readonly onRefresh?: () => void;
  private values = new Map<string, string>();
  private conflicts: string[] = [];
  private skipped = 0;
  private lastRefreshAt: number | null = null;
  private lastError: string | null = null;
  private token: {value: string; expiresAt: number} | null = null;
  /** Whether the site answers the current list endpoint; older sites only have the legacy one. */
  private legacyList = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<boolean> | null = null;
  private disposed = false;

  constructor(config: InfisicalConfig, options: InfisicalSourceOptions = {}) {
    this.config = normalizeInfisicalConfig(config);
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.onChange = options.onChange;
    this.onRefresh = options.onRefresh;
  }

  names(): string[] {
    return [...this.values.keys()].sort();
  }

  get(name: string): string | undefined {
    return this.values.get(name);
  }

  has(name: string): boolean {
    return this.values.has(name);
  }

  /** Every value held, for redaction. */
  secretValues(): string[] {
    return [...this.values.values()];
  }

  status(): InfisicalSourceStatus {
    return {
      secretCount: this.values.size,
      lastRefreshAt: this.lastRefreshAt,
      lastError: this.lastError,
      conflicts: [...this.conflicts],
      skipped: this.skipped,
    };
  }

  /** Reads on the configured interval, and once right away unless `now` is false. */
  start(now = true): void {
    if (this.disposed || this.timer) return;
    if (now) void this.refresh();
    this.timer = setInterval(
      () => void this.refresh(),
      this.config.refreshMinutes * 60_000,
    );

    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.token = null;
  }

  /** Reads every path again. A failure keeps the last good values and records the error. Resolves whether it worked. */
  refresh(): Promise<boolean> {
    this.running ??= this.refreshOnce().finally(() => {
      this.running = null;
    });

    return this.running;
  }

  /** Reads every path once without keeping anything. Throws when the site can't be read. */
  async read(): Promise<InfisicalSnapshot> {
    const values = new Map<string, string>();
    const conflicts = new Set<string>();
    let skipped = 0;

    for (const path of this.config.paths) {
      const found = await this.listPath(path);
      const here = new Map<string, string>();

      for (const {secretKey, secretValue} of found) {
        if (!McpSecretName.safeParse(secretKey).success) {
          skipped++;
          continue;
        }

        if (here.has(secretKey)) conflicts.add(secretKey);
        else here.set(secretKey, secretValue);
      }

      for (const [name, value] of here) {
        if (values.has(name)) conflicts.add(name);
        else values.set(name, value);
      }
    }

    return {values, conflicts: [...conflicts].sort(), skipped};
  }

  private async refreshOnce(): Promise<boolean> {
    let changed: string[] = [];
    let ok = false;

    try {
      const next = await this.read();
      if (this.disposed) return false;
      const names = new Set([...this.values.keys(), ...next.values.keys()]);
      changed = [...names]
        .filter(n => this.values.get(n) !== next.values.get(n))
        .sort();

      this.values = next.values;
      this.conflicts = next.conflicts;
      this.skipped = next.skipped;
      this.lastRefreshAt = this.now();
      this.lastError = null;
      ok = true;
    } catch (err) {
      if (this.disposed) return false;
      this.lastError = safeMessage(err);
    }

    if (changed.length > 0) this.onChange?.(changed);
    this.onRefresh?.();

    return ok;
  }

  /** One folder's secrets: its own first, then imported ones it doesn't define, the last import winning. */
  private async listPath(path: string): Promise<SecretItem[]> {
    const body = (await this.authorized(token => this.list(path, token))) as {
      secrets?: unknown;
      imports?: unknown;
    } | null;

    const own = secretItems(body?.secrets);
    const seen = new Set(own.map(s => s.secretKey));
    const imported: SecretItem[] = [];
    const imports = Array.isArray(body?.imports) ? body.imports : [];

    for (const entry of [...imports].reverse()) {
      for (const item of secretItems((entry as {secrets?: unknown})?.secrets)) {
        if (seen.has(item.secretKey)) continue;
        seen.add(item.secretKey);
        imported.push(item);
      }
    }

    return [...own, ...imported];
  }

  /** Runs a call with a token, logging in again once when the site answers 401. */
  private async authorized<T>(call: (token: string) => Promise<T>): Promise<T> {
    try {
      return await call(await this.accessToken());
    } catch (err) {
      if (!(err instanceof InfisicalHttpError) || err.status !== 401) throw err;
      this.token = null;

      return call(await this.accessToken());
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now())
      return this.token.value;
    this.token = null;

    const res = await this.request(
      `${this.config.siteUrl}/api/v1/auth/universal-auth/login`,
      {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
        }),
      },
      'sign-in',
    );

    const body = (await this.json(res, 'sign-in')) as {
      accessToken?: unknown;
      expiresIn?: unknown;
    } | null;

    if (typeof body?.accessToken !== 'string' || !body.accessToken)
      throw new Error('Infisical sign-in failed: the answer held no token.');
    const seconds =
      typeof body.expiresIn === 'number' && body.expiresIn > 0
        ? body.expiresIn
        : 0;

    this.token = {
      value: body.accessToken,
      expiresAt: this.now() + seconds * 1000 - TOKEN_MARGIN_MS,
    };

    return body.accessToken;
  }

  private async list(path: string, token: string): Promise<unknown> {
    const headers = {authorization: `Bearer ${token}`};
    const {projectId, environment, recursive, siteUrl} = this.config;

    if (!this.legacyList) {
      const query = new URLSearchParams({
        projectId,
        environment,
        secretPath: path,
        viewSecretValue: 'true',
        expandSecretReferences: 'true',
        recursive: String(recursive),
        includeImports: 'true',
      });

      try {
        const res = await this.request(
          `${siteUrl}/api/v4/secrets?${query}`,
          {headers},
          'read',
        );

        return await this.json(res, 'read');
      } catch (err) {
        if (!(err instanceof InfisicalHttpError) || err.status !== 404)
          throw err;
      }
    }

    // Sites older than the v4 endpoint.
    const query = new URLSearchParams({
      workspaceId: projectId,
      environment,
      secretPath: path,
      viewSecretValue: 'true',
      expandSecretReferences: 'true',
      recursive: String(recursive),
      include_imports: 'true',
    });

    const res = await this.request(
      `${siteUrl}/api/v3/secrets/raw?${query}`,
      {headers},
      'read',
    );

    const body = await this.json(res, 'read');
    this.legacyList = true;

    return body;
  }

  private async request(
    url: string,
    init: RequestInit,
    what: string,
  ): Promise<Response> {
    let res: Response;

    try {
      res = await this.fetchFn(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const name = (err as {name?: string} | null)?.name;

      throw new Error(
        name === 'TimeoutError' || name === 'AbortError'
          ? `Infisical ${what} failed: no answer within ${Math.round(this.timeoutMs / 1000)} seconds.`
          : `Infisical ${what} failed: the site could not be reached.`,
      );
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new InfisicalHttpError(res.status, what);
    }

    return res;
  }

  private async json(res: Response, what: string): Promise<unknown> {
    try {
      return await res.json();
    } catch {
      throw new Error(`Infisical ${what} failed: the answer was not JSON.`);
    }
  }
}

/** An error's text when it is one of ours; a fixed line otherwise, so nothing from a response is repeated. */
function safeMessage(err: unknown): string {
  return err instanceof Error && err.message.startsWith('Infisical ')
    ? err.message
    : 'Infisical read failed.';
}
