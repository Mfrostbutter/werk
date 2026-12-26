import {
  type MemoryScope,
  memoryScopeKey,
  type Profile,
  profileMemoryScopes,
} from '@n8n-werk/protocol';
import type {
  Workspace,
  WorkspaceGroup,
} from '@n8n-werk/protocol/host-api/types';

/** What the Memory page shows: what waits for approval, or one place's entries. */
export type MemoryView = 'pending' | `scope:${string}`;

export const placeView = (key: string): MemoryView => `scope:${key}`;

/**
 * A place memory is kept: yours, one workspace's (a `Workspace`, by its id), one named project's inside a workspace
 * (a `WorkspaceGroup`), or an outside system's.
 */
export interface MemoryPlace {
  key: string;
  scope: MemoryScope;
  /** "You", the workspace's name, or "<project> · <workspace>" for a named project. */
  name: string;
  /** The workspace it's named after or sits in; absent for yours. */
  project?: Workspace;
  /** The named project it belongs to, for a `group` scope. */
  group?: Pick<WorkspaceGroup, 'id' | 'name'>;
  /** A shared memory a role reads: its entries are shown and never changed. */
  readOnly?: boolean;
}

/** An operator role's places: the person's own notes under it, then each shared memory it reads. None without memory. */
export function rolePlaces(
  profile: Pick<Profile, 'id' | 'mode' | 'memory'> | null | undefined,
): MemoryPlace[] {
  const scopes = profileMemoryScopes(profile);
  if (!scopes) return [];

  return [
    {key: memoryScopeKey(scopes.own), scope: scopes.own, name: 'Your notes'},
    ...scopes.shared.map(scope => ({
      key: memoryScopeKey(scope),
      scope,
      name: `${scope.kind === 'team' ? scope.teamId : ''} (shared)`,
      readOnly: true,
    })),
  ];
}

/** The view the Memory page shows: for a role, always one of its places, its own notes when the view is none of them. */
export function shownMemoryView(
  view: MemoryView,
  places: readonly MemoryPlace[],
  role: boolean,
): MemoryView {
  if (!role || !places.length) return view;

  return places.some(p => placeView(p.key) === view)
    ? view
    : placeView(places[0]!.key);
}
