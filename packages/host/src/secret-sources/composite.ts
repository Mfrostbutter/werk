import type {SecretStore} from '@n8n-werk/mcp';
import type {McpSecretSource} from '@n8n-werk/protocol';

/** A read-only place `${NAME}` values come from besides the saved secrets. */
export interface SecretReader {
  names(): string[];
  get(name: string): string | undefined;
}

/** A secret store that can say where each name's value comes from. */
export interface SourcedSecretStore extends SecretStore {
  source(name: string): McpSecretSource | undefined;
}

/**
 * Saved secrets with a remote source in front: a name the remote source has is answered by it, any other by the
 * saved secrets. Saving and deleting only ever touch the saved secrets.
 */
export function compositeSecrets(
  local: SecretStore,
  remote: () => SecretReader | null,
): SourcedSecretStore {
  const set = local.set?.bind(local);

  return {
    names: () =>
      [...new Set([...(remote()?.names() ?? []), ...local.names()])].sort(),
    get: name => remote()?.get(name) ?? local.get(name),
    ...(set ? {set} : {}),
    source: name => {
      const inRemote = remote()?.get(name) !== undefined;
      const inLocal = local.names().includes(name);
      if (inRemote) return inLocal ? 'both' : 'infisical';

      return inLocal ? 'local' : undefined;
    },
  };
}
