import type {FavoriteModel, Profile} from '@n8n-werk/protocol';

/** What a refused switch to a model the profile does not list says. */
export const MODEL_NOT_ALLOWED_ERROR =
  'This profile does not allow that model. Pick one of the models it lists.';

/**
 * The model a profile holds a chat to: one of its entries, or `app-default` when it lists models and the app offers
 * none of them. Undefined when the profile lists no models, so nothing is held.
 */
export type ProfileModel = FavoriteModel | 'app-default' | undefined;

/** The entries of a profile the app offers a model for; undefined when the profile lists none at all. */
export function offeredProfileModels(
  profile: Pick<Profile, 'models'> | null | undefined,
  offered: (modelId: string) => boolean,
): FavoriteModel[] | undefined {
  return profile?.models?.filter(m => offered(m.modelId));
}

/**
 * The entry a chat runs on under a profile: the one for the model it has stored when the profile lists it, else the
 * profile's default, else its first. Entries the app offers no model for are skipped.
 */
export function profileModel(
  profile: Pick<Profile, 'name' | 'models' | 'defaultModel'> | null | undefined,
  storedModelId: string | null | undefined,
  offered: (modelId: string) => boolean,
  warn: (message: string) => void = console.warn,
): ProfileModel {
  const entries = offeredProfileModels(profile, offered);
  if (!profile || !entries) return undefined;

  if (entries.length === 0) {
    warn(
      `Profile "${profile.name}" lists models, and this app offers none of them. Its chats run on the app's default model.`,
    );

    return 'app-default';
  }

  return (
    entries.find(m => m.modelId === storedModelId) ??
    entries.find(m => m.modelId === profile.defaultModel) ??
    entries[0]!
  );
}

/**
 * The entry a new chat starts on under a profile: the model picked for it on the blank page, else the profile's
 * default, else the one the app starts new threads on when the profile lists it, else its first.
 */
export function newChatProfileModel(
  profile: Pick<Profile, 'name' | 'models' | 'defaultModel'> | null | undefined,
  pickedModelId: string | null | undefined,
  appDefaultModelId: string | null | undefined,
  offered: (modelId: string) => boolean,
  warn: (message: string) => void = console.warn,
): ProfileModel {
  const entries = offeredProfileModels(profile, offered);
  const start = [pickedModelId, profile?.defaultModel, appDefaultModelId].find(
    id => id && entries?.some(m => m.modelId === id),
  );

  return profileModel(profile, start, offered, warn);
}

/** Throws when a profile that lists models is asked for one it does not list. A profile with none offered refuses nothing. */
export function assertProfileAllowsModel(
  profile: Pick<Profile, 'models'> | null | undefined,
  modelId: string,
  offered: (modelId: string) => boolean,
): void {
  const entries = offeredProfileModels(profile, offered);
  if (!entries || entries.length === 0) return;
  if (!entries.some(m => m.modelId === modelId))
    throw new Error(MODEL_NOT_ALLOWED_ERROR);
}

interface ProfileScope {
  settings: {activeProfile: Profile | null};
  store: {thread(id: string): {reviewOf?: unknown} | undefined};
  bots?: {
    ofThread(threadId: string): unknown;
    ofProject?(projectId: string): unknown;
  };
  env?: {ephemeral?: boolean; reviewProfile?: boolean};
}

/**
 * The profile whose models hold a thread, or a blank page in a project: the active one for the person's own chats,
 * null for a bot's conversation, a review or a headless run.
 */
export function modelProfile(
  ctx: ProfileScope,
  threadId: string | null | undefined,
  projectId?: string,
): Profile | null {
  if (ctx.env?.ephemeral || ctx.env?.reviewProfile) return null;

  if (threadId) {
    if (ctx.store.thread(threadId)?.reviewOf) return null;
    if (ctx.bots?.ofThread(threadId)) return null;
  }

  if (projectId && ctx.bots?.ofProject?.(projectId)) return null;

  return ctx.settings.activeProfile;
}
