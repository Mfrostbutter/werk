import {CheckIcon, ChevronDownIcon, UserRoundIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {useFeatureFlag} from '@/features/feature-flags';
import {useSettings} from '@/features/settings';
import {host} from '@/lib/host';

/**
 * Shows the profile the user works under and switches it, from the foot of the sidebar. Shown only while the
 * `profiles` feature flag is on. An assigned profile shows as its name alone unless the managed file allows switching.
 */
export function ProfileSwitch({
  onManage,
}: {
  /** Opens Settings → Profiles. */
  onManage: () => void;
}): ReactNode {
  const on = useFeatureFlag('profiles');
  const settings = useSettings();
  if (!on || !settings) return null;

  const {profiles, activeProfileId, profilesManaged} = settings;
  const active = profiles.find(p => p.id === activeProfileId);
  const label = active?.name ?? 'No profile';
  const pick = (id: string | null) =>
    void host
      .updateSettings({activeProfileId: id})
      .catch((err: unknown) => console.error(err));

  // An assigned role without the switcher: its name, and nothing to click.
  if (!settings.profileSwitcher)
    return (
      <div
        aria-label={`Profile: ${label}`}
        title={`Profile: ${label}`}
        className="mb-1 flex h-7 w-full items-center gap-1.5 px-2 text-[11px] font-medium text-ink"
      >
        <UserRoundIcon size={12} className="shrink-0 text-muted-ink" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      </div>
    );

  // Assigned profiles can't be dropped for none, or edited.
  const choices = profilesManaged
    ? profiles
    : [{id: null, name: 'No profile'}, ...profiles];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`Profile: ${label}`}
            title={`Profile: ${label}`}
            className="mb-1 flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-(--radius-xs) px-2 text-[11px] font-medium text-ink transition-colors duration-(--duration-fast) hover:bg-floor-hover"
          />
        }
      >
        <UserRoundIcon size={12} className="shrink-0 text-muted-ink" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <ChevronDownIcon size={10} className="shrink-0 text-muted-soft" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="min-w-48">
        {choices.map(({id, name}) => (
          <DropdownMenuItem key={id ?? 'none'} onClick={() => pick(id)}>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {id === activeProfileId && (
              <CheckIcon size={12} className="text-muted-soft" />
            )}
          </DropdownMenuItem>
        ))}
        {/* An operator has no Profiles tab to open. */}
        {!profilesManaged && active?.mode !== 'operator' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onManage}>
              Manage profiles…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
