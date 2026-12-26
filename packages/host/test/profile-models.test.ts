import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mock, test} from 'node:test';

import {listProviders, snapshotCatalog} from '@n8n-werk/core';

import {
  assertProfileAllowsModel,
  MODEL_NOT_ALLOWED_ERROR,
  modelProfile,
  newChatProfileModel,
  profileModel,
} from '../src/profile-models.ts';
import {testEnv} from './host-env.ts';

const catalog = snapshotCatalog();
const all = () => true;

const quiet = () => {};

const support = {
  id: 'p1',
  name: 'Support',
  models: [
    {modelId: 'a/small', effort: 'low', contextLimit: 50_000},
    {modelId: 'a/large'},
  ],
  defaultModel: 'a/large',
};

test('a profile without a model list holds a chat to nothing', () => {
  assert.equal(profileModel(null, 'a/small', all, quiet), undefined);
  assert.equal(profileModel({name: 'Open'}, 'a/small', all, quiet), undefined);
});

test('a chat on a listed model keeps it; any other falls to the default, then the first entry', () => {
  assert.deepEqual(
    profileModel(support, 'a/small', all, quiet),
    support.models[0],
  );

  assert.deepEqual(
    profileModel(support, 'b/other', all, quiet),
    support.models[1],
  );

  assert.deepEqual(
    profileModel(support, undefined, all, quiet),
    support.models[1],
  );

  assert.deepEqual(
    profileModel({...support, defaultModel: undefined}, 'b/other', all, quiet),
    support.models[0],
  );
});

test("a new chat starts on the profile's default; a model picked on the blank page wins, and the app's own default only without one", () => {
  // The app last started threads on the small model: the profile's default still wins.
  assert.deepEqual(
    newChatProfileModel(support, undefined, 'a/small', all, quiet),
    support.models[1],
  );

  assert.deepEqual(
    newChatProfileModel(support, 'a/small', 'a/large', all, quiet),
    support.models[0],
  );

  // A pick the profile does not list counts for nothing.
  assert.deepEqual(
    newChatProfileModel(support, 'b/other', 'a/small', all, quiet),
    support.models[1],
  );

  const noDefault = {...support, defaultModel: undefined};
  assert.deepEqual(
    newChatProfileModel(noDefault, undefined, 'a/large', all, quiet),
    support.models[1],
  );

  assert.deepEqual(
    newChatProfileModel(noDefault, undefined, 'b/other', all, quiet),
    support.models[0],
  );

  // A default the app offers no model for is skipped.
  assert.deepEqual(
    newChatProfileModel(
      support,
      undefined,
      'a/small',
      id => id === 'a/small',
      quiet,
    ),
    support.models[0],
  );

  assert.equal(
    newChatProfileModel(null, 'a/small', 'a/small', all, quiet),
    undefined,
  );

  // An existing chat keeps its stored model when the profile lists it.
  assert.deepEqual(
    profileModel(support, 'a/small', all, quiet),
    support.models[0],
  );
});

test('entries the app offers no model for are skipped, and with none left the app default is used with a warning', () => {
  const onlySmall = (id: string) => id === 'a/small';

  assert.deepEqual(
    profileModel(support, 'a/large', onlySmall, quiet),
    support.models[0],
  );

  const warn = mock.fn();
  assert.equal(
    profileModel(support, 'a/small', () => false, warn),
    'app-default',
  );

  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /Support/);
});

test('a switch to a model off the list is refused, unless the profile lists none or none is offered', () => {
  assert.doesNotThrow(() => assertProfileAllowsModel(support, 'a/small', all));
  assert.throws(() => assertProfileAllowsModel(support, 'b/other', all), {
    message: MODEL_NOT_ALLOWED_ERROR,
  });

  assert.throws(
    () => assertProfileAllowsModel(support, 'a/large', id => id === 'a/small'),
    {message: MODEL_NOT_ALLOWED_ERROR},
  );

  assert.doesNotThrow(() => assertProfileAllowsModel(null, 'b/other', all));
  assert.doesNotThrow(() =>
    assertProfileAllowsModel({name: 'Open'} as never, 'b/other', all),
  );

  assert.doesNotThrow(() =>
    assertProfileAllowsModel(support, 'b/other', () => false),
  );
});

test("bots' conversations, reviews and headless runs are held by no profile", () => {
  const settings = {activeProfile: support as never};
  const store = {
    thread: (id: string) => (id === 'review' ? {reviewOf: 't1'} : {}),
  };

  const bots = {
    ofThread: (id: string) => (id === 'bot-thread' ? {id: 'b1'} : undefined),
    ofProject: (id: string) => (id === 'bot-project' ? {id: 'b1'} : undefined),
  };

  assert.equal(modelProfile({settings, store, bots}, 't1'), support);
  assert.equal(modelProfile({settings, store, bots}, null, 'proj'), support);
  assert.equal(modelProfile({settings, store, bots}, 'bot-thread'), null);
  assert.equal(
    modelProfile({settings, store, bots}, null, 'bot-project'),
    null,
  );

  assert.equal(modelProfile({settings, store, bots}, 'review'), null);
  assert.equal(
    modelProfile({settings, store, bots, env: {ephemeral: true}}, 't1'),
    null,
  );

  assert.equal(
    modelProfile({settings, store, bots, env: {reviewProfile: true}}, 't1'),
    null,
  );
});

/** An app with two models, a project, and an active profile that lists the given entries. */
async function heldApp(models: object[], defaultModel?: string) {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {applySettings} = await import('../src/settings-apply.ts');
  const {resolveRuntime} = await import('../src/runtime.ts');

  const home = mkdtempSync(path.join(tmpdir(), 'werk-held-'));
  const repo = path.join(home, 'repo');
  mkdirSync(repo, {recursive: true});
  const store = await WorkspaceStore.open(null, path.join(home, 'data'));
  const settings = await SettingsStore.open({
    ...testEnv(path.join(home, 'data')),
    featureFlags: {profiles: true},
  });

  const credentialId = settings.addCredential(
    {
      name: 'Anthropic',
      providerId: 'anthropic',
      adapter: 'anthropic',
      apiKey: 'key',
    },
    listProviders(catalog),
  );

  const [sonnet, haiku] = settings.addModels(
    ['claude-sonnet-5-5', 'claude-haiku-4-5'].map(modelId => ({
      kind: 'catalog' as const,
      providerId: 'anthropic',
      modelId,
      credentialId,
    })),
    catalog,
  );

  const project = store.createWorkspace({
    name: 'repo',
    sources: [{kind: 'folder', path: repo}],
  });

  const setProfile = (list: object[], def?: string) =>
    settings.update({
      profiles: [
        {
          id: 'p1',
          name: 'Support',
          models: list,
          ...(def && {defaultModel: def}),
        },
      ],
      activeProfileId: 'p1',
    } as never);

  setProfile(models, defaultModel);

  const offered = (id: string) => Boolean(settings.model(id));
  const ctx = {
    settings,
    store,
    threads: {
      invalidate: mock.fn(),
      invalidateAll: mock.fn(),
      applyPolicy: mock.fn(),
    },
    catalog,
    broadcastSession: mock.fn(),
    broadcastSettings: mock.fn(),
  } as never;

  return {
    store,
    settings,
    sonnet: sonnet!,
    haiku: haiku!,
    setProfile,
    start: (modelId: string, own: object = {}) =>
      store.createThread(project.id, 'hi', modelId, undefined, 'local', own),
    apply: (req: object) => applySettings(ctx, req as never),
    /** What a turn of the thread would run on, held the way the host holds it. */
    runtime: (threadId: string, warn: (m: string) => void = quiet) =>
      resolveRuntime(
        settings,
        store,
        catalog,
        (() => ({})) as never,
        project.id,
        threadId,
        undefined,
        [],
        [],
        undefined,
        [],
        undefined,
        profileModel(
          settings.activeProfile,
          store.thread(threadId)?.modelId,
          offered,
          warn,
        ),
      ),
  };
}

test('a thread on a model off the list runs on the profile default, at that entry effort and context limit', async () => {
  const app = await heldApp([]);
  const levels = app.settings.model(app.haiku)!.reasoning?.levels ?? [];
  const effort = levels[0];
  app.setProfile(
    [{modelId: app.haiku, ...(effort && {effort}), contextLimit: 40_000}],
    app.haiku,
  );

  // Started before the profile, on another model, with its own higher settings.
  const thread = app.start(app.sonnet, {contextLimit: 150_000});
  const runtime = app.runtime(thread.id);

  assert.equal(runtime.modelId, app.haiku);
  assert.equal(runtime.contextWindow, 40_000);
  assert.equal(runtime.threadContextLimit, 40_000);
  if (effort) assert.equal(runtime.effort, effort);
});

test('a thread on a listed model keeps it, and its own effort and context limit give way to the entry', async () => {
  const app = await heldApp([]);
  const levels = app.settings.model(app.sonnet)!.reasoning!.levels;
  const [low, high] = [levels[0]!, levels.at(-1)!];
  app.setProfile([{modelId: app.haiku}, {modelId: app.sonnet, effort: low}]);

  const thread = app.start(app.sonnet, {effort: high, contextLimit: 30_000});
  const runtime = app.runtime(thread.id);

  assert.equal(runtime.modelId, app.sonnet);
  assert.equal(runtime.effort, low);
  // The entry sets no limit, so the thread's own cap is not used either.
  assert.equal(runtime.threadContextLimit, null);
});

test('without a profile list a thread runs on its own model and settings', async () => {
  const app = await heldApp([]);
  app.settings.update({activeProfileId: null});
  const thread = app.start(app.sonnet, {contextLimit: 30_000});
  const runtime = app.runtime(thread.id);

  assert.equal(runtime.modelId, app.sonnet);
  assert.equal(runtime.threadContextLimit, 30_000);
});

test('with none of its models offered a profile chat runs on the app default and says so', async () => {
  const app = await heldApp([{modelId: 'nobody/none'}]);
  const thread = app.start(app.sonnet);
  const warn = mock.fn();
  const runtime = app.runtime(thread.id, warn);

  assert.equal(runtime.modelId, app.settings.modelFor(undefined)!.id);
  assert.equal(warn.mock.callCount(), 1);
});

test('changing a thread to a model off the list is refused and leaves the thread as it was', async () => {
  const app = await heldApp([]);
  app.setProfile([{modelId: app.haiku}]);
  const thread = app.start(app.haiku);

  assert.throws(
    () =>
      app.apply({
        type: 'settings.selectModel',
        modelId: app.sonnet,
        threadId: thread.id,
      }),
    {message: MODEL_NOT_ALLOWED_ERROR},
  );

  assert.equal(app.store.thread(thread.id)!.modelId, app.haiku);

  // The model new threads start on is held the same way.
  assert.throws(
    () => app.apply({type: 'settings.selectModel', modelId: app.sonnet}),
    {message: MODEL_NOT_ALLOWED_ERROR},
  );

  app.setProfile([{modelId: app.haiku}, {modelId: app.sonnet}]);
  app.apply({
    type: 'settings.selectModel',
    modelId: app.sonnet,
    threadId: thread.id,
  });

  assert.equal(app.store.thread(thread.id)!.modelId, app.sonnet);
});

test('a model picked on the blank page under a profile is kept for the next chat only, by profile', async () => {
  const app = await heldApp([]);
  app.setProfile([{modelId: app.haiku}, {modelId: app.sonnet}], app.haiku);

  app.apply({type: 'settings.selectModel', modelId: app.sonnet});
  assert.deepEqual(app.settings.newChatModel, {
    profileId: 'p1',
    modelId: app.sonnet,
  });

  // A pick in a thread is that thread's, and is not kept for new chats.
  app.settings.newChatModel = null;
  const thread = app.start(app.haiku);
  app.apply({
    type: 'settings.selectModel',
    modelId: app.sonnet,
    threadId: thread.id,
  });

  assert.equal(app.settings.newChatModel, null);
  assert.equal(app.store.thread(thread.id)?.modelId, app.sonnet);

  // Without a model list there is nothing to hold.
  app.settings.update({activeProfileId: null});
  app.apply({type: 'settings.selectModel', modelId: app.sonnet});
  assert.equal(app.settings.newChatModel, null);
});
