import {type Profile, profileMemoryScopes} from '@n8n-werk/protocol';

/** Whether the app runs in operator mode: the profiles feature is on and the active profile is an operator's. */
export function operatorMode(
  settings:
    | {
        featureFlags: {profiles: boolean};
        profiles: readonly Profile[];
        activeProfileId: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!settings?.featureFlags.profiles) return false;

  return (
    settings.profiles.find(p => p.id === settings.activeProfileId)?.mode ===
    'operator'
  );
}

/** The active profile's rail shortcuts; none with the feature off or no profile. */
export function profileLinks(
  settings: Parameters<typeof operatorMode>[0],
): NonNullable<Profile['links']> {
  if (!settings?.featureFlags.profiles) return [];

  return (
    settings.profiles.find(p => p.id === settings.activeProfileId)?.links ?? []
  );
}

/** The operator profile in use when it gives the person a memory of their own; undefined for any other. */
export function operatorMemoryProfile(
  settings: Parameters<typeof operatorMode>[0],
): Profile | undefined {
  if (!settings || !operatorMode(settings)) return undefined;
  const profile = settings.profiles.find(
    p => p.id === settings.activeProfileId,
  );

  return profileMemoryScopes(profile) ? profile : undefined;
}

/**
 * The MCP servers an operator's profile gives its chats whose connection is not working: failed, refused, or
 * missing a value. One still starting, idle or turned off is not counted.
 */
export function brokenProfileServers(
  profile: Pick<Profile, 'mcpServers'> | null | undefined,
  servers: readonly {
    name: string;
    state: string;
    missingSecrets?: readonly string[] | undefined;
  }[],
): string[] {
  if (!profile) return [];
  const wanted = profile.mcpServers;

  return servers
    .filter(
      s =>
        (!wanted || wanted.includes(s.name)) &&
        s.state !== 'disabled' &&
        (s.state === 'error' ||
          s.state === 'needs-auth' ||
          Boolean(s.missingSecrets?.length)),
    )
    .map(s => s.name);
}

/** The rail's built-in items. Pages that mods add are not in this list: they always show. */
export type RailItem =
  | 'bots'
  | 'chats'
  | 'workspaces'
  | 'new-workspace'
  | 'tasks'
  | 'memory'
  | 'scratchpad'
  | 'keep-awake'
  | 'settings'
  | 'account';

/** The built-in rail items an operator keeps. */
export const OPERATOR_RAIL_ITEMS: readonly RailItem[] = [
  'chats',
  'settings',
  'account',
];

/**
 * Whether the rail shows a built-in item: all of them for a builder, the short list for an operator, and Memory
 * too for an operator whose profile has one.
 */
export function railItemShown(
  item: RailItem,
  operator: boolean,
  memory = false,
): boolean {
  return (
    !operator ||
    OPERATOR_RAIL_ITEMS.includes(item) ||
    (memory && item === 'memory')
  );
}

/** The rail pages an operator has no button for; one left open is closed. */
export const OPERATOR_CLOSED_RAIL_PAGES: readonly string[] = [
  'bots',
  'todos',
  'memory',
  'scratchpad',
];

/** Whether a rail page stays open: an operator's hidden ones do not, but for Memory when their profile has one. */
export function railPageAllowed(
  page: string,
  operator: boolean,
  memory = false,
): boolean {
  return (
    !operator ||
    !OPERATOR_CLOSED_RAIL_PAGES.includes(page) ||
    (memory && page === 'memory')
  );
}

const OPERATOR_HIDDEN_COMMANDS: readonly string[] = [
  'project',
  'worktree',
  'manage-worktrees',
  'new-sub-thread',
  'voice-control',
  'terminal',
  'changes',
  'import',
  'bots',
  'todos',
  'memory',
  'scratchpad',
  'mcp',
];

/**
 * Whether the palette offers a command to an operator. Workspace, worktree, model and builder pages are left out;
 * chats, mod commands and the Settings tabs that are shown stay, and Memory when the profile has one.
 */
export function operatorKeepsCommand(
  command: {
    id: string;
    group?: string;
  },
  memory = false,
): boolean {
  if (memory && command.id === 'memory') return true;
  if (command.id.startsWith('project:')) return false;
  // The open thread's model, effort and subagent pickers.
  if (command.group === 'Thread') return false;

  return !OPERATOR_HIDDEN_COMMANDS.includes(command.id);
}

const PERSONAL_FOLDERS = ['/n8n Werk/Personal', '/n8n Loop/Personal'];

/**
 * The Personal workspace among the projects, found by its folder: the one place an operator's chats start in.
 * Undefined when it has not been made yet.
 */
export function chatHomeProject<
  T extends {sources: readonly {kind: string; path?: string}[]},
>(projects: readonly T[]): T | undefined {
  return projects.find(p =>
    p.sources.some(s => {
      if (s.kind !== 'folder' || !s.path) return false;
      const path = s.path.replaceAll('\\', '/').replace(/\/+$/, '');

      return PERSONAL_FOLDERS.some(end => path.endsWith(end));
    }),
  );
}
