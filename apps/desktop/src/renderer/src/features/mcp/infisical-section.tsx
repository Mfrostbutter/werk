import type {McpInfisicalStatus} from '@n8n-werk/protocol';
import {useState} from 'react';

import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {relativeTime, useRelativeTimeTick} from '@/lib/relative-time';

import {
  infisicalConnection,
  infisicalFields,
  type InfisicalFields,
  infisicalStatusLine,
} from './infisical-form';
import type {useInfisical} from './use-infisical';

type Infisical = ReturnType<typeof useInfisical>;

/** The Infisical connection `${NAME}` values are read from, beside the saved secrets. */
export function InfisicalSection({infisical}: {infisical: Infisical}) {
  const {status} = infisical;
  if (!status) return null;

  // The form starts over when the saved connection changes, not when its status is read again.
  const saved = JSON.stringify([
    status.siteUrl,
    status.clientId,
    status.projectId,
    status.environment,
    status.paths,
    status.recursive,
    status.refreshMinutes,
  ]);

  return (
    <SettingsSection
      title={
        <span className="flex items-center gap-2">
          Infisical
          {status.configured && (
            <Badge variant={status.connected ? 'success' : 'warning'}>
              {status.connected ? 'Connected' : 'Not connected'}
            </Badge>
          )}
        </span>
      }
      hint={
        <>
          Read {'${NAME}'} values from an Infisical project with a machine
          identity. A value rotated there reaches its servers on the next
          refresh. Read only: nothing is written to Infisical, and its values
          are kept in memory, never saved or synced.
        </>
      }
    >
      <InfisicalForm key={saved} status={status} infisical={infisical} />
    </SettingsSection>
  );
}

function InfisicalForm({
  status,
  infisical,
}: {
  status: McpInfisicalStatus;
  infisical: Infisical;
}) {
  const {busy, error, run} = infisical;
  const [fields, setFields] = useState(() => infisicalFields(status));
  const [note, setNote] = useState<{ok: boolean; text: string} | null>(null);
  useRelativeTimeTick();

  const set = <K extends keyof InfisicalFields>(
    key: K,
    value: InfisicalFields[K],
  ) => {
    setFields(f => ({...f, [key]: value}));
    setNote(null);
  };

  /** The typed connection, or a note on what is missing. */
  const typed = () => {
    const result = infisicalConnection(fields, status.hasClientSecret);
    if ('connection' in result) return result.connection;
    setNote({ok: false, text: result.missing});

    return null;
  };

  const test = async () => {
    const connection = typed();
    if (!connection) return;
    const answer = await run({type: 'mcp.infisical.test', connection});
    const outcome = answer?.test;
    if (!outcome) return;
    setNote(
      outcome.ok
        ? {
            ok: true,
            text: `It works: ${outcome.secretCount} ${outcome.secretCount === 1 ? 'secret' : 'secrets'} found.`,
          }
        : {ok: false, text: outcome.error ?? "The connection didn't work."},
    );
  };

  const save = async () => {
    const connection = typed();
    if (!connection) return;
    const answer = await run({type: 'mcp.infisical.save', connection});
    if (!answer) return;
    setFields(f => ({...f, clientSecret: ''}));
    setNote(null);
  };

  const text = (
    key: Exclude<keyof InfisicalFields, 'recursive'>,
    label: string,
    placeholder: string,
    extra: {type?: string; mono?: boolean; narrow?: boolean} = {},
  ) => (
    <Input
      type={extra.type}
      value={fields[key]}
      onChange={e => set(key, e.target.value)}
      placeholder={placeholder}
      aria-label={label}
      className={`${extra.narrow ? 'w-24' : 'w-72'} max-w-full ${extra.mono ? 'font-mono' : ''}`}
      spellCheck={false}
      autoComplete="off"
    />
  );

  const problem = error ?? status.lastError;

  return (
    <SettingsCard>
      <SettingsRow
        title="Site URL"
        description="Where your Infisical runs. Plain http only on this computer or a private network."
      >
        {text('siteUrl', 'Site URL', 'https://secrets.example.com')}
      </SettingsRow>
      <SettingsRow
        title="Machine identity"
        description="A Universal Auth client ID and client secret with read access to the project."
      >
        {text('clientId', 'Client ID', 'Client ID', {mono: true})}
        {text(
          'clientSecret',
          'Client secret',
          status.hasClientSecret ? 'Saved' : 'Client secret',
          {type: 'password'},
        )}
      </SettingsRow>
      <SettingsRow
        title="Project"
        description="The project ID and the environment's slug, such as prod."
      >
        {text('projectId', 'Project ID', 'Project ID', {mono: true})}
        {text('environment', 'Environment', 'prod', {mono: true, narrow: true})}
      </SettingsRow>
      <SettingsRow
        title="Paths"
        description="Folders to read, separated by commas. When a name is in two, the first path wins."
      >
        {text('paths', 'Paths', '/', {mono: true})}
      </SettingsRow>
      <SettingsRow
        title="Include subfolders"
        description="Read the folders under each path too."
      >
        <Switch
          aria-label="Include subfolders"
          checked={fields.recursive}
          onCheckedChange={recursive => set('recursive', recursive)}
        />
      </SettingsRow>
      <SettingsRow
        title="Refresh every"
        description="Minutes between reads, 1 to 1440."
      >
        {text('refreshMinutes', 'Refresh minutes', '5', {
          type: 'number',
          narrow: true,
        })}
      </SettingsRow>
      <SettingsRow
        title="Connection"
        description={
          <>
            {infisicalStatusLine(status, relativeTime)}
            {problem && (
              <span className="block text-destructive">{problem}</span>
            )}
            {note && (
              <span
                className={`block ${note.ok ? 'text-success-ink' : 'text-destructive'}`}
              >
                {note.text}
              </span>
            )}
          </>
        }
      >
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void test()}
        >
          {busy === 'mcp.infisical.test' ? 'Testing…' : 'Test'}
        </Button>
        <Button size="sm" disabled={busy !== null} onClick={() => void save()}>
          {busy === 'mcp.infisical.save' ? 'Saving…' : 'Save'}
        </Button>
        {status.configured && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run({type: 'mcp.infisical.refresh'})}
            >
              {busy === 'mcp.infisical.refresh' ? 'Refreshing…' : 'Refresh now'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                confirm(
                  'Disconnect Infisical? Servers that use its values stop until the values are saved here.',
                ) && void run({type: 'mcp.infisical.disconnect'})
              }
            >
              Disconnect
            </Button>
          </>
        )}
      </SettingsRow>
    </SettingsCard>
  );
}
