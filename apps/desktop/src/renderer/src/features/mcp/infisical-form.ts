import type {
  McpInfisicalConnection,
  McpInfisicalStatus,
  McpSecretSource,
} from '@n8n-werk/protocol';

/** The Infisical fields as typed. Paths are separated by commas; the client secret is empty to keep the saved one. */
export interface InfisicalFields {
  siteUrl: string;
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: string;
  paths: string;
  recursive: boolean;
  refreshMinutes: string;
}

/** The fields a status fills in. The client secret is never sent back, so it always starts empty. */
export function infisicalFields(
  status: McpInfisicalStatus | null,
): InfisicalFields {
  return {
    siteUrl: status?.siteUrl ?? '',
    clientId: status?.clientId ?? '',
    clientSecret: '',
    projectId: status?.projectId ?? '',
    environment: status?.environment ?? '',
    paths: (status?.paths ?? ['/']).join(', '),
    recursive: status?.recursive ?? false,
    refreshMinutes: String(status?.refreshMinutes ?? 5),
  };
}

/** The connection the fields stand for, or what is still missing. */
export function infisicalConnection(
  fields: InfisicalFields,
  hasSavedSecret: boolean,
): {connection: McpInfisicalConnection} | {missing: string} {
  const required: [string, string][] = [
    ['site URL', fields.siteUrl],
    ['client ID', fields.clientId],
    ['project ID', fields.projectId],
    ['environment', fields.environment],
  ];

  const blank = required.find(([, value]) => !value.trim());
  if (blank) return {missing: `Enter the ${blank[0]}.`};
  if (!fields.clientSecret && !hasSavedSecret)
    return {missing: 'Enter the client secret.'};
  const minutes = Number(fields.refreshMinutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    return {missing: 'Refresh takes a whole number of minutes, 1 to 1440.'};
  const paths = fields.paths
    .split(/[\n,]/)
    .map(p => p.trim())
    .filter(Boolean);

  return {
    connection: {
      siteUrl: fields.siteUrl.trim(),
      clientId: fields.clientId.trim(),
      ...(fields.clientSecret ? {clientSecret: fields.clientSecret} : {}),
      projectId: fields.projectId.trim(),
      environment: fields.environment.trim(),
      paths: paths.length > 0 ? paths : ['/'],
      recursive: fields.recursive,
      refreshMinutes: minutes,
    },
  };
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** One line on how the connection is doing: how many secrets, when they were read, and what was left out. */
export function infisicalStatusLine(
  status: McpInfisicalStatus,
  age: (ms: number) => string,
): string {
  if (!status.configured) return 'Not connected.';
  const parts = [count(status.secretCount, 'secret', 'secrets')];

  if (status.lastRefreshAt === null) parts.push('not read yet');
  else {
    const when = age(status.lastRefreshAt);
    parts.push(when === 'now' ? 'read just now' : `read ${when} ago`);
  }

  if (status.skipped > 0)
    parts.push(
      `${count(status.skipped, 'key', 'keys')} skipped for a name that can't be written as \${NAME}`,
    );
  if (status.conflicts.length > 0)
    parts.push(
      `in more than one path, first path used: ${status.conflicts.join(', ')}`,
    );

  return `${parts.join(' · ')}.`;
}

/** What a saved-secrets row says about where its value comes from. */
export function secretSourceText(source: McpSecretSource | undefined): string {
  if (source === 'infisical') return 'From Infisical';
  if (source === 'both') return 'Saved here too; the Infisical value is used';

  return 'Saved';
}
