import type {SecretStore} from '@n8n-werk/mcp';
import type {
  McpInfisicalConnection,
  McpInfisicalStatus,
  McpSecretSource,
} from '@n8n-werk/protocol';

import {compositeSecrets, type SourcedSecretStore} from './composite';
import {
  type InfisicalConfig,
  INFISICAL_DEFAULT_REFRESH_MINUTES,
  InfisicalSource,
  type InfisicalSourceOptions,
  normalizeInfisicalConfig,
} from './infisical';

/** What a refused request says while an operator profile is in use. */
export const INFISICAL_NOT_ALLOWED_ERROR =
  'This profile does not allow managing the Infisical connection.';

const UNREADABLE_SECRET_ERROR =
  "The saved client secret couldn't be read on this computer. Enter it again.";

/** Where the connection is kept: the settings store. */
export interface InfisicalConnectionStore {
  readonly mcpSecrets: SecretStore;
  readonly infisicalConnection: InfisicalConfig | null;
  setInfisicalConnection(config: InfisicalConfig | null): void;
}

export interface InfisicalSecretsOptions {
  settings: InfisicalConnectionStore;
  /** Told the names whose value changed, appeared or disappeared. */
  onChange?: (names: string[]) => void;
  /** Told when the status changed without a value changing, e.g. a refresh failed. */
  onStatus?: () => void;
  fetch?: InfisicalSourceOptions['fetch'];
  now?: InfisicalSourceOptions['now'];
  timeoutMs?: number;
}

/**
 * MCP secrets read from Infisical, in front of the saved ones. Keeps the saved connection running and answers
 * the requests that show or change it.
 */
export class InfisicalSecrets {
  /** What the MCP service reads `${NAME}` values from. */
  readonly store: SourcedSecretStore;
  private readonly settings: InfisicalConnectionStore;
  private readonly options: InfisicalSecretsOptions;
  private source: InfisicalSource | null = null;
  /** Why the saved connection can't be used at all. */
  private configError: string | null = null;

  constructor(options: InfisicalSecretsOptions) {
    this.options = options;
    this.settings = options.settings;
    this.store = compositeSecrets(this.settings.mcpSecrets, () => this.source);
  }

  /** Starts reading from the saved connection, if there is one. */
  start(): void {
    if (this.source) return;
    this.open(this.settings.infisicalConnection)?.start();
  }

  dispose(): void {
    this.source?.dispose();
    this.source = null;
  }

  /** Every value read from Infisical, for redaction. */
  secretValues(): string[] {
    return this.source?.secretValues() ?? [];
  }

  status(): McpInfisicalStatus {
    const saved = this.settings.infisicalConnection;
    const state = this.source?.status();
    const sources: Record<string, McpSecretSource> = {};

    for (const name of this.store.names()) {
      const source = this.store.source(name);
      if (source) sources[name] = source;
    }

    return {
      configured: Boolean(saved),
      connected: Boolean(
        state && state.lastRefreshAt !== null && !state.lastError,
      ),
      hasClientSecret: Boolean(saved?.clientSecret),
      ...(saved
        ? {
            siteUrl: saved.siteUrl,
            clientId: saved.clientId,
            projectId: saved.projectId,
            environment: saved.environment,
          }
        : {}),
      paths: saved?.paths ?? ['/'],
      recursive: saved?.recursive ?? false,
      refreshMinutes:
        saved?.refreshMinutes ?? INFISICAL_DEFAULT_REFRESH_MINUTES,
      secretCount: state?.secretCount ?? 0,
      lastRefreshAt: state?.lastRefreshAt ?? null,
      lastError: this.configError ?? state?.lastError ?? null,
      conflicts: state?.conflicts ?? [],
      skipped: state?.skipped ?? 0,
      sources,
    };
  }

  /** Saves the connection, replacing any saved one, and reads from it once before answering. */
  async save(input: McpInfisicalConnection): Promise<McpInfisicalStatus> {
    const config = this.resolve(input);
    const gone = this.source?.names() ?? [];
    this.source?.dispose();
    this.source = null;
    this.settings.setInfisicalConnection(config);
    if (gone.length > 0) this.options.onChange?.(gone);
    const source = this.open(config);
    await source?.refresh();
    source?.start(false);

    return this.status();
  }

  /** Tries a connection without saving it or keeping what it read. */
  async test(input: McpInfisicalConnection): Promise<McpInfisicalStatus> {
    let test: McpInfisicalStatus['test'];

    try {
      const probe = new InfisicalSource(this.resolve(input), {
        fetch: this.options.fetch,
        now: this.options.now,
        timeoutMs: this.options.timeoutMs,
      });

      const found = await probe.read();
      probe.dispose();
      test = {
        ok: true,
        secretCount: found.values.size,
        conflicts: found.conflicts,
        skipped: found.skipped,
      };
    } catch (err) {
      test = {
        ok: false,
        secretCount: 0,
        conflicts: [],
        skipped: 0,
        error: (err as Error).message,
      };
    }

    return {...this.status(), test};
  }

  /** Reads the saved connection again now. */
  async refresh(): Promise<McpInfisicalStatus> {
    if (!this.source && !this.configError)
      throw new Error('No Infisical connection is saved.');
    await this.source?.refresh();

    return this.status();
  }

  /** Forgets the connection and every value read from it. */
  disconnect(): McpInfisicalStatus {
    const gone = this.source?.names() ?? [];
    this.source?.dispose();
    this.source = null;
    this.configError = null;
    this.settings.setInfisicalConnection(null);
    if (gone.length > 0) this.options.onChange?.(gone);
    else this.options.onStatus?.();

    return this.status();
  }

  /** The full config a request stands for. A missing client secret is the saved one, for the same site and ID only. */
  private resolve(input: McpInfisicalConnection): InfisicalConfig {
    const candidate = normalizeInfisicalConfig({
      ...input,
      clientSecret: input.clientSecret ?? 'pending',
    });

    if (input.clientSecret) return candidate;
    const saved = this.settings.infisicalConnection;

    if (
      !saved?.clientSecret ||
      saved.siteUrl !== candidate.siteUrl ||
      saved.clientId !== candidate.clientId
    )
      throw new Error('Enter the Infisical client secret.');

    return {...candidate, clientSecret: saved.clientSecret};
  }

  private open(config: InfisicalConfig | null): InfisicalSource | null {
    this.configError = null;
    if (!config) return null;

    if (!config.clientSecret) {
      this.configError = UNREADABLE_SECRET_ERROR;

      return null;
    }

    try {
      this.source = new InfisicalSource(config, {
        fetch: this.options.fetch,
        now: this.options.now,
        timeoutMs: this.options.timeoutMs,
        onChange: names => this.options.onChange?.(names),
        onRefresh: () => this.options.onStatus?.(),
      });
    } catch (err) {
      this.configError = (err as Error).message;
    }

    return this.source;
  }
}
