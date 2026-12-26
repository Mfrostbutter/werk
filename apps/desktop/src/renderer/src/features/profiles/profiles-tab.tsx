import {
  type FavoriteModel,
  MAX_PROFILE_MODELS,
  MAX_PROFILES,
  type Profile,
} from '@n8n-werk/protocol';
import type {SettingsUpdate} from '@n8n-werk/protocol/host-api/inputs';
import type {AppSettings} from '@n8n-werk/protocol/host-api/types';
import {ChevronDownIcon, CircleAlertIcon, PlusIcon, XIcon} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {Field, FieldDescription, FieldLabel} from '@/components/field';
import {PageForm} from '@/components/page';
import {
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {useMcpView} from '@/features/mcp';
import {useSkills} from '@/features/skills';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {contextLimitOptions, formatTokens} from '@/lib/model-format';

import {
  draftOf,
  parseList,
  profileModelLabel,
  PROFILE_LIMIT_NOTE,
  profileOf,
  PROFILES_ASSIGNED_NOTE,
  profileSummary,
  projectIncomplete,
  setDraftModel,
  toggleListItem,
} from './profile-form';

type ModelInfo = AppSettings['models'][number];

type Save = (update: SettingsUpdate) => Promise<void>;

/**
 * The roles the user works under: add, edit and delete them, and pick the active one. Assigned profiles are listed
 * read-only.
 */
export function ProfilesTab({
  settings,
  blurb,
  onSave,
}: {
  settings: AppSettings;
  blurb: string;
  onSave: Save;
}): ReactNode {
  const {profiles, activeProfileId, profilesManaged: managed} = settings;
  // The profile in the dialog: one being edited, or `new`.
  const [editing, setEditing] = useState<Profile | 'new' | null>(null);

  const saveProfile = (profile: Profile) =>
    onSave({
      profiles: profiles.some(p => p.id === profile.id)
        ? profiles.map(p => (p.id === profile.id ? profile : p))
        : [...profiles, profile],
    });

  const remove = (profile: Profile) => {
    if (!window.confirm(`Delete the profile "${profile.name}"?`)) return;
    void onSave({profiles: profiles.filter(p => p.id !== profile.id)});
  };

  return (
    <>
      <SettingsHeader title="Profiles" description={blurb} />
      <p className="mb-4 type-small text-muted-ink">{PROFILE_LIMIT_NOTE}</p>
      <SettingsSection
        title={managed ? 'Assigned profiles' : 'Your profiles'}
        hint={
          managed
            ? PROFILES_ASSIGNED_NOTE
            : 'The active profile applies to your own chats from their next message. Bots keep their own apps and skills.'
        }
        actions={
          managed ? undefined : (
            <Button
              variant="outline"
              size="sm"
              disabled={profiles.length >= MAX_PROFILES}
              onClick={() => setEditing('new')}
            >
              <PlusIcon />
              Add profile
            </Button>
          )
        }
      >
        <SettingsCard>
          {profiles.length === 0 && (
            <SettingsRow
              title="No profiles yet"
              description="Without a profile, chats get every skill and MCP server."
            />
          )}
          {profiles.map(profile => {
            const active = profile.id === activeProfileId;

            return (
              <SettingsRow
                key={profile.id}
                title={
                  <span className="flex items-center gap-2">
                    {profile.name}
                    {active && <Badge variant="secondary">Active</Badge>}
                  </span>
                }
                description={
                  <>
                    {profileSummary(profile)}
                    {managed &&
                      profile.models?.map(entry => (
                        <span key={entry.modelId} className="block">
                          {profileModelLabel(
                            entry,
                            settings.models,
                            entry.modelId === profile.defaultModel,
                          )}
                        </span>
                      ))}
                  </>
                }
              >
                {!managed && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void onSave({
                          activeProfileId: active ? null : profile.id,
                        })
                      }
                    >
                      {active ? 'Stop using' : 'Use'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setEditing(profile)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => remove(profile)}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </SettingsRow>
            );
          })}
        </SettingsCard>
      </SettingsSection>
      {editing && !managed && (
        <ProfileDialog
          profile={editing === 'new' ? undefined : editing}
          models={settings.models}
          onClose={() => setEditing(null)}
          onSave={saveProfile}
        />
      )}
    </>
  );
}

function ProfileDialog({
  profile,
  models,
  onClose,
  onSave,
}: {
  profile?: Profile;
  /** The models the app offers, to list from. */
  models: readonly ModelInfo[];
  onClose: () => void;
  onSave: (profile: Profile) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => draftOf(profile));
  const [error, setError] = useState<string | null>(null);
  const skills = useSkills(null).view?.skills ?? [];
  const servers = useMcpView().view?.servers ?? [];
  const set = (patch: Partial<typeof draft>) => setDraft({...draft, ...patch});
  const valid = draft.name.trim().length > 0 && !projectIncomplete(draft);

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[min(720px,calc(100%-2rem))] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {profile ? `Edit ${profile.name}` : 'Add profile'}
          </DialogTitle>
          <DialogDescription>
            Chats under this profile use the changes from their next message.
          </DialogDescription>
        </DialogHeader>
        <PageForm
          className="gap-5"
          onSubmit={async e => {
            e.preventDefault();
            if (!valid) return;

            try {
              await onSave(
                profileOf(profile?.id ?? crypto.randomUUID(), draft),
              );

              onClose();
            } catch (err) {
              setError(ipcErrorMessage(err));
            }
          }}
        >
          <Field>
            <FieldLabel htmlFor="profile-name">Name</FieldLabel>
            <Input
              id="profile-name"
              value={draft.name}
              maxLength={60}
              onChange={e => set({name: e.target.value})}
              placeholder="Support"
              autoFocus
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-instructions">Instructions</FieldLabel>
            <Textarea
              id="profile-instructions"
              value={draft.instructions}
              maxLength={20_000}
              onChange={e => set({instructions: e.target.value})}
              className="max-h-60"
            />
            <FieldDescription>
              Added to the context of every chat under this profile.
            </FieldDescription>
          </Field>
          <ListField
            id="profile-skills"
            label="Skills"
            value={draft.skills}
            onChange={skills => set({skills})}
            known={skills.map(s => s.name)}
            pick="Pick skills"
            description="Skill names, separated by commas. Leave empty for all skills."
          />
          <ListField
            id="profile-servers"
            label="MCP servers"
            value={draft.mcpServers}
            onChange={mcpServers => set({mcpServers})}
            known={servers.map(s => s.name)}
            pick="Pick servers"
            description="Server names, separated by commas. Leave empty for all enabled servers."
          />
          <ModelsField
            entries={draft.models}
            defaultModel={draft.defaultModel}
            models={models}
            onChange={(entries, defaultModel) =>
              set({models: entries, defaultModel})
            }
          />
          <Field>
            <FieldLabel htmlFor="profile-project-name">n8n project</FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="profile-project-name"
                aria-label="Project name"
                value={draft.projectName}
                maxLength={200}
                onChange={e => set({projectName: e.target.value})}
                placeholder="Orders"
                className="min-w-0 flex-1"
              />
              <Input
                id="profile-project-id"
                aria-label="Project ID"
                value={draft.projectId}
                maxLength={200}
                onChange={e => set({projectId: e.target.value})}
                placeholder="Project ID"
                spellCheck={false}
                className="min-w-0 flex-1"
              />
            </div>
            <FieldDescription>
              The one project this role works in, by name and ID. Mods use it to
              show only that project's messages. Fill in both, or leave both
              empty.
            </FieldDescription>
          </Field>
          <Field>
            <div className="flex items-center justify-between gap-3">
              <FieldLabel htmlFor="profile-operator">Operator mode</FieldLabel>
              <Switch
                id="profile-operator"
                checked={draft.mode === 'operator'}
                onCheckedChange={on => set({mode: on ? 'operator' : 'builder'})}
              />
            </div>
            <FieldDescription>
              For someone who reviews and approves rather than builds. Chats
              lose the terminal, file and code tools and always ask first; the
              terminal, files, changes and most of Settings are hidden.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-labels">Labels</FieldLabel>
            <Input
              id="profile-labels"
              value={draft.labels}
              onChange={e => set({labels: e.target.value})}
              placeholder="inbox:orders"
              spellCheck={false}
            />
            <FieldDescription>
              Short tags mods can read, separated by commas.
            </FieldDescription>
          </Field>
          {error && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              {profile ? 'Save' : 'Add profile'}
            </Button>
          </DialogFooter>
        </PageForm>
      </DialogContent>
    </Dialog>
  );
}

/** A comma-separated list of names, with a menu that ticks the known ones in and out of it. */
function ListField({
  id,
  label,
  value,
  onChange,
  known,
  pick,
  description,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The names to offer in the menu. */
  known: readonly string[];
  pick: string;
  description: string;
}) {
  const chosen = parseList(value);
  const options = [...new Set(known)].sort((a, b) => a.localeCompare(b));

  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="All"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        {options.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button type="button" variant="outline" />}
            >
              {pick}
              <ChevronDownIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-72 overflow-y-auto"
            >
              {options.map(name => (
                <DropdownMenuCheckboxItem
                  key={name}
                  checked={chosen.includes(name)}
                  closeOnClick={false}
                  onCheckedChange={() => onChange(toggleListItem(value, name))}
                >
                  {name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <FieldDescription>{description}</FieldDescription>
    </Field>
  );
}

const fieldSelectClass =
  'h-8 min-w-0 rounded-xs border border-input bg-transparent px-2 type-small text-ink outline-none focus-visible:border-ring';

/** The models a profile's chats may use: each with a fixed effort and context limit, one of them the default. */
function ModelsField({
  entries,
  defaultModel,
  models,
  onChange,
}: {
  entries: readonly FavoriteModel[];
  defaultModel: string;
  models: readonly ModelInfo[];
  onChange: (entries: FavoriteModel[], defaultModel: string) => void;
}) {
  const unlisted = models.filter(
    m => m.keySource !== 'missing' && !entries.some(e => e.modelId === m.id),
  );

  const change = (entry: FavoriteModel) =>
    onChange(setDraftModel(entries, entry.modelId, entry), defaultModel);

  return (
    <Field>
      <FieldLabel htmlFor="profile-add-model">Models</FieldLabel>
      {entries.map(entry => {
        const model = models.find(m => m.id === entry.modelId);
        const levels = model?.reasoning?.levels ?? [];
        const sizes = model
          ? contextLimitOptions(
              model.contextWindow,
              entry.contextLimit ?? undefined,
            )
          : [];

        return (
          <div key={entry.modelId} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate type-small text-ink">
              {model?.name ?? `${entry.modelId} (not available here)`}
            </span>
            {levels.length > 0 && (
              <select
                aria-label="Effort"
                className={fieldSelectClass}
                value={entry.effort ?? ''}
                onChange={e =>
                  change({...entry, effort: e.target.value || null})
                }
              >
                <option value="">Model's effort</option>
                {levels.map(l => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            )}
            {sizes.length > 1 && (
              <select
                aria-label="Context limit"
                className={fieldSelectClass}
                value={entry.contextLimit ?? ''}
                onChange={e =>
                  change({
                    ...entry,
                    contextLimit: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              >
                <option value="">Model's context</option>
                {sizes.map(n => (
                  <option key={n} value={n}>
                    {formatTokens(n)}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1 type-caption text-muted-ink">
              <input
                type="radio"
                name="profile-default-model"
                checked={defaultModel === entry.modelId}
                onChange={() => onChange([...entries], entry.modelId)}
              />
              Default
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove ${model?.name ?? entry.modelId}`}
              onClick={() =>
                onChange(
                  setDraftModel(entries, entry.modelId, null),
                  defaultModel === entry.modelId ? '' : defaultModel,
                )
              }
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
      {unlisted.length > 0 && entries.length < MAX_PROFILE_MODELS && (
        <select
          id="profile-add-model"
          className={fieldSelectClass}
          value=""
          onChange={e => {
            if (e.target.value)
              onChange(
                setDraftModel(entries, e.target.value, {
                  modelId: e.target.value,
                }),
                defaultModel,
              );
          }}
        >
          <option value="">Add a model...</option>
          {unlisted.map(m => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      )}
      <FieldDescription>
        Chats under this profile use only these models, at the effort and
        context limit set here. Leave empty for any model. A new chat starts on
        the default, or on the first when none is marked.
      </FieldDescription>
    </Field>
  );
}
