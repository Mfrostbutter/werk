import type {Profile} from '@n8n-werk/protocol';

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

/** Whether the rail shows a built-in item: all of them for a builder, the short list for an operator. */
export function railItemShown(item: RailItem, operator: boolean): boolean {
  return !operator || OPERATOR_RAIL_ITEMS.includes(item);
}

/** The rail pages an operator has no button for; one left open is closed. */
export const OPERATOR_CLOSED_RAIL_PAGES: readonly string[] = [
  'bots',
  'todos',
  'memory',
  'scratchpad',
];

/** Whether a rail page stays open: an operator's hidden ones do not. */
export function railPageAllowed(page: string, operator: boolean): boolean {
  return !operator || !OPERATOR_CLOSED_RAIL_PAGES.includes(page);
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
 * chats, mod commands and the Settings tabs that are shown stay.
 */
export function operatorKeepsCommand(command: {
  id: string;
  group?: string;
}): boolean {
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
