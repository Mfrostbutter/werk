import type {Profile} from '@n8n-werk/protocol';

/**
 * Whether a profile lists and opens a thread, by the id of the profile it was made under. An operator sees only its
 * own; any other profile, or none, sees untagged threads and those of profiles that are not an operator's.
 */
export function profileSeesThread(
  active: Pick<Profile, 'id' | 'mode'> | null | undefined,
  profiles: readonly Pick<Profile, 'id' | 'mode'>[],
  threadProfileId: string | undefined,
): boolean {
  if (active?.mode === 'operator') return threadProfileId === active.id;
  if (threadProfileId === undefined) return true;

  return profiles.find(p => p.id === threadProfileId)?.mode !== 'operator';
}
