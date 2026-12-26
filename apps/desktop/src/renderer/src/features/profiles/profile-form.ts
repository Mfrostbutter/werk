import type {FavoriteModel, Profile, ProfileMode} from '@n8n-werk/protocol';

/** What the profile form holds: the lists as comma-separated text, where empty means no restriction. */
export interface ProfileDraft {
  name: string;
  instructions: string;
  skills: string;
  mcpServers: string;
  /** The tools allowed per MCP server; the form has no control for it and saves it as it was. */
  mcpTools?: Profile['mcpTools'];
  mcpReadOnlyTools?: Profile['mcpReadOnlyTools'];
  /** An operator role's memory; the form has no control for it and saves it as it was. */
  memory?: Profile['memory'];
  labels: string;
  /** The n8n project's id and name; a project is saved only when both are filled in. */
  projectId: string;
  projectName: string;
  mode: ProfileMode;
  /** The models its chats may use, each with its fixed effort and context limit; empty means any model. */
  models: FavoriteModel[];
  /** The listed model a new chat starts on; empty means the first. */
  defaultModel: string;
}

/** What a profile does and does not limit, said on the tab so nobody takes it for access control. */
export const PROFILE_LIMIT_NOTE =
  'A profile limits what you are offered in the app. What you can actually reach is enforced by the credential each MCP server uses.';

/** Said in place of the editing controls when the profiles come from a managed file. */
export const PROFILES_ASSIGNED_NOTE =
  'These profiles are assigned to you and cannot be changed here.';

/** Whether a project draft is half filled in: one of id and name without the other. */
export function projectIncomplete(
  draft: Pick<ProfileDraft, 'projectId' | 'projectName'>,
): boolean {
  return Boolean(draft.projectId.trim()) !== Boolean(draft.projectName.trim());
}

/** The names in a comma- or line-separated field, trimmed, without repeats. */
export function parseList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map(s => s.trim())
        .filter(Boolean),
    ),
  ];
}

const formatList = (items: readonly string[] | undefined): string =>
  (items ?? []).join(', ');

/** Adds the name to a list field, or takes it out when it's there. */
export function toggleListItem(text: string, name: string): string {
  const items = parseList(text);

  return formatList(
    items.includes(name) ? items.filter(i => i !== name) : [...items, name],
  );
}

export function draftOf(profile?: Profile): ProfileDraft {
  return {
    name: profile?.name ?? '',
    instructions: profile?.instructions ?? '',
    skills: formatList(profile?.skills),
    mcpServers: formatList(profile?.mcpServers),
    ...(profile?.mcpTools && {mcpTools: profile.mcpTools}),
    ...(profile?.mcpReadOnlyTools && {
      mcpReadOnlyTools: profile.mcpReadOnlyTools,
    }),
    ...(profile?.memory && {memory: profile.memory}),
    labels: formatList(profile?.labels),
    projectId: profile?.project?.id ?? '',
    projectName: profile?.project?.name ?? '',
    mode: profile?.mode ?? 'builder',
    models: profile?.models ?? [],
    defaultModel: profile?.defaultModel ?? '',
  };
}

/** The profile a draft saves as; an empty field leaves its key out. */
export function profileOf(id: string, draft: ProfileDraft): Profile {
  const instructions = draft.instructions.trim();
  const skills = parseList(draft.skills);
  const mcpServers = parseList(draft.mcpServers);
  const labels = parseList(draft.labels);
  const projectId = draft.projectId.trim();
  const projectName = draft.projectName.trim();
  const models = draft.models.map(modelEntry);

  return {
    id,
    name: draft.name.trim(),
    ...(instructions && {instructions}),
    ...(skills.length > 0 && {skills}),
    ...(mcpServers.length > 0 && {mcpServers}),
    ...(draft.mcpTools && {mcpTools: draft.mcpTools}),
    ...(draft.mcpReadOnlyTools && {
      mcpReadOnlyTools: draft.mcpReadOnlyTools,
    }),
    ...(draft.memory && {memory: draft.memory}),
    ...(labels.length > 0 && {labels}),
    ...(projectId &&
      projectName && {project: {id: projectId, name: projectName}}),
    // Builder is the default, so only operator is written down.
    ...(draft.mode === 'operator' && {mode: 'operator' as const}),
    ...(models.length > 0 && {models}),
    // A default that is no longer listed is dropped.
    ...(models.some(m => m.modelId === draft.defaultModel) && {
      defaultModel: draft.defaultModel,
    }),
  };
}

/** A model entry as it is saved: unset effort, context limit and speed are left out. */
function modelEntry(entry: FavoriteModel): FavoriteModel {
  return {
    modelId: entry.modelId,
    ...(entry.effort && {effort: entry.effort}),
    ...(entry.contextLimit != null && {contextLimit: entry.contextLimit}),
    ...(entry.fast != null && {fast: entry.fast}),
  };
}

/** The draft's models with one added, changed or taken out; a model is listed once. */
export function setDraftModel(
  models: readonly FavoriteModel[],
  modelId: string,
  entry: FavoriteModel | null,
): FavoriteModel[] {
  if (!entry) return models.filter(m => m.modelId !== modelId);
  if (!models.some(m => m.modelId === modelId)) return [...models, entry];

  return models.map(m => (m.modelId === modelId ? entry : m));
}

interface NamedModel {
  id: string;
  name: string;
  keySource?: string;
}

/**
 * The models the composer offers under a profile, in the profile's order: undefined when it lists none, so every
 * model is offered. Entries the app has no usable model for are left out.
 */
export function profilePickerModels<M extends NamedModel>(
  profile: Pick<Profile, 'models' | 'defaultModel'> | null | undefined,
  models: readonly M[],
): M[] | undefined {
  if (!profile?.models) return undefined;

  // The default comes first: it is what a chat on a model off the list runs on.
  const entries = [...profile.models].sort(
    (a, b) =>
      Number(b.modelId === profile.defaultModel) -
      Number(a.modelId === profile.defaultModel),
  );

  return entries.flatMap(entry => {
    const model = models.find(m => m.id === entry.modelId);

    return model && model.keySource !== 'missing' ? [model] : [];
  });
}

/** A profile entry on one line: the model's name, then its fixed effort and context limit. */
export function profileModelLabel(
  entry: FavoriteModel,
  models: readonly NamedModel[],
  isDefault = false,
): string {
  const name = models.find(m => m.id === entry.modelId)?.name;

  return [
    name ?? `${entry.modelId} (not available here)`,
    ...(entry.effort ? [`${entry.effort} effort`] : []),
    ...(entry.contextLimit != null
      ? [`${Math.round(entry.contextLimit / 1000)}k context`]
      : []),
    ...(entry.fast ? ['fast'] : []),
    ...(isDefault ? ['default'] : []),
  ].join(' · ');
}

/** A line under a profile's name saying what it limits. */
export function profileSummary(profile: Profile): string {
  const count = (items: readonly unknown[] | undefined, noun: string) =>
    items ? `${items.length} ${noun}${items.length === 1 ? '' : 's'}` : null;

  const parts = [
    ...(profile.mode === 'operator' ? ['Operator'] : []),
    ...(profile.project ? [`Project ${profile.project.name}`] : []),
    count(profile.skills, 'skill') ?? 'All skills',
    count(profile.mcpServers, 'MCP server') ?? 'All MCP servers',
    ...(profile.models ? [count(profile.models, 'model')!] : []),
    ...(profile.instructions ? ['Instructions'] : []),
    ...(profile.labels?.length ? [profile.labels.join(', ')] : []),
  ];

  return parts.join(' · ');
}
