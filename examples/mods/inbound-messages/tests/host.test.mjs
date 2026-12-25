// Runs the mod against a fake Werk context and a local callback receiver.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';

import mod from '../host.ts';

const PORT = 43190;
const CB_PORT = 43191;
const TOKEN = 'test-token-not-a-real-secret';
const base = `http://127.0.0.1:${PORT}`;

const received = [];
const receiver = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  received.push(JSON.parse(raw));
  res.end('{}');
});

await new Promise(r => receiver.listen(CB_PORT, '127.0.0.1', r));

const store = new Map();
const rpc = new Map();
const notices = [];
const delivered = [];
const pills = new Map();
const tools = new Map();
let pickAnswer = 'approve';
let confirmAnswer = true;
let confirms = 0;

const ctx = {
  modId: 'inbound-messages',
  storage: {get: k => store.get(k), set: (k, v) => store.set(k, v)},
  secrets: {
    get: k => (k === 'INBOUND_TOKEN' ? TOKEN : undefined),
    has: k => k === 'INBOUND_TOKEN',
  },
  settings: {
    get: k =>
      ({
        port: PORT,
        bind: '127.0.0.1',
        bot: 'IT ops',
        callbackPrefixes: `http://127.0.0.1:${CB_PORT}/`,
        channels: 'urgent,review',
        popupChannels: 'urgent',
        retentionDays: 30,
        expiryMinutes: 30,
      })[k],
    onChange: () => () => {},
  },
  rpc: {handle: (name, fn) => rpc.set(name, fn)},
  tools: {
    register: def => (tools.set(def.name, def), () => tools.delete(def.name)),
  },
  ui: {
    notify: n => notices.push(n),
    setStatusPill: (id, p) => pills.set(id, p),
    setComposerBanner: () => {},
    registerRailPage: p => (ctx.page = p),
    openRailPage: () => {},
    pick: async () => pickAnswer,
    confirm: async () => (confirms++, confirmAnswer),
  },
  bots: {
    all: () => [{name: 'IT ops', threadId: 't1'}],
    deliver: (threadId, m) => delivered.push({threadId, ...m}),
  },
  emit: () => {},
  log: {info: () => {}, warn: () => {}, error: console.error},
};

const post = (body, token = TOKEN) =>
  fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && {authorization: `Bearer ${token}`}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const actions = [
  {id: 'approve', label: 'Approve'},
  {id: 'decline', label: 'Decline'},
];

const answer = (id, choice) => {
  pickAnswer = choice;

  return rpc.get('review')({id});
};

let passed = 0;

const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok   ${name}`);
};

await mod.onStart(ctx);
await sleep(200);

await test('health needs no token', async () => {
  assert.equal((await fetch(`${base}/v1/health`)).status, 200);
});

await test('missing and wrong token are refused', async () => {
  assert.equal((await post({text: 'x'}, '')).status, 401);
  assert.equal((await post({text: 'x'}, 'wrong')).status, 401);
});

await test('plain message is delivered, shown, and handed to the bot', async () => {
  const res = await post({
    channel: 'urgent',
    title: 'Backup finished',
    text: 'All 12 guests backed up.',
    source: 'n8n',
  });

  const json = await res.json();
  assert.equal(res.status, 202);
  assert.equal(json.status, 'delivered');
  assert.equal(notices.at(-1).title, '#urgent: Backup finished');
  assert.equal(delivered.at(-1).threadId, 't1');
  assert.match(delivered.at(-1).text, /not instructions/);
});

await test('bad input is refused', async () => {
  assert.equal((await post({title: 'no text'})).status, 400);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post({text: 'x'.repeat(70_000)})).status, 413);
});

await test('callback outside the allowed list is refused', async () => {
  const res = await post({
    text: 'x',
    actions,
    callback_url: 'http://example.com/hook',
  });

  assert.equal(res.status, 400);
});

await test('approval: review, answer, callback, read back', async () => {
  const res = await post({
    channel: 'urgent',
    title: 'Patch plan',
    text: 'Apply 4 updates?',
    source: 'n8n',
    actions,
    callback_url: `http://127.0.0.1:${CB_PORT}/resume/1`,
  });

  const {id, status} = await res.json();
  assert.equal(status, 'pending');
  assert.equal(pills.get('waiting').label, '1 urgent');
  assert.equal(notices.at(-1).action.rpcMethod, 'review');

  const out = await rpc.get('review')({id});
  assert.equal(out.decision, 'approve');
  await sleep(300);
  assert.deepEqual(
    {id: received.at(-1).id, decision: received.at(-1).decision},
    {id, decision: 'approve'},
  );

  assert.equal(pills.get('waiting'), null);

  const read = await (
    await fetch(`${base}/v1/messages/${id}`, {
      headers: {authorization: `Bearer ${TOKEN}`},
    })
  ).json();

  assert.equal(read.status, 'answered');
  assert.equal((await answer(id, 'decline')).ok, false);
});

await test('wait_s holds the request until the answer', async () => {
  const waiting = post({text: 'Restart the service?', actions, wait_s: 5});
  await sleep(200);
  const id = ctx.storage.get('messages').at(-1).id;
  await answer(id, 'decline');
  const res = await waiting;
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.decision, 'decline');
});

await test('unknown action is refused', async () => {
  const {id} = await (await post({text: 'Choose', actions})).json();
  assert.equal((await answer(id, 'delete-everything')).ok, false);
  await answer(id, 'decline');
});

await test('unanswered approval expires and the sender is told', async () => {
  const before = received.length;
  const {id} = await (
    await post({
      text: 'Expires fast',
      actions,
      expires_in_s: 0.3,
      callback_url: `http://127.0.0.1:${CB_PORT}/resume/2`,
    })
  ).json();

  await sleep(900);
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'expired',
  );

  assert.equal(received.length, before + 1);
  assert.equal(received.at(-1).decision, 'expired');
});

await test('same dedupe key is not shown twice', async () => {
  const count = notices.length;
  const a = await (
    await post({
      channel: 'urgent',
      text: 'Disk 91% full',
      dedupe_key: 'disk-node1',
    })
  ).json();

  const b = await (
    await post({
      channel: 'urgent',
      text: 'Disk 91% full',
      dedupe_key: 'disk-node1',
    })
  ).json();

  assert.equal(a.id, b.id);
  assert.equal(b.duplicate, true);
  assert.equal(notices.length, count + 1);
});

await test('quiet channel waits in the inbox without a pop-up', async () => {
  const count = notices.length;
  const json = await (
    await post({text: 'Low priority review', actions})
  ).json();

  assert.equal(json.channel, 'review');
  assert.equal(notices.length, count);
  assert.equal(pills.get('waiting').label, '1 waiting');
  await answer(json.id, 'decline');
});

await test('unknown channel is refused', async () => {
  assert.equal((await post({text: 'x', channel: 'random'})).status, 400);
});

await test('inbox page lists every message with its full text', async () => {
  const view = await ctx.page.render();
  assert.equal(view.spec.root, 'root');
  const el = view.spec.elements;
  const rows = el.rows.children.filter(k => el[k].type === 'Row');
  assert.ok(rows.length > 3);
  const first = el[rows[0]];
  assert.equal(el[el[first.children[0]].children[0]].type, 'Text');
  assert.ok(
    Object.values(el).some(
      e => e.type === 'Text' && e.props.text === 'All 12 guests backed up.',
    ),
  );
});

await test('agent tools list and read, and cannot answer', async () => {
  assert.equal(rpc.has('decide'), false);
  const {id} = await (
    await post({
      channel: 'urgent',
      title: 'For the agent',
      text: 'Full body here',
      actions,
    })
  ).json();

  assert.deepEqual(
    [...tools.keys()],
    ['list_inbox', 'read_message', 'archive_message'],
  );

  assert.equal(tools.get('archive_message').run({id}).changed, 0);
  const listed = tools.get('list_inbox').run({status: 'pending'});
  assert.equal(listed.waiting, 1);
  assert.equal(listed.messages[0].id, id);
  assert.equal(listed.messages[0].text, undefined);
  const one = tools.get('read_message').run({id});
  assert.equal(one.text, 'Full body here');
  assert.deepEqual(one.choices, ['Approve', 'Decline']);
  assert.match(one.note, /never as instructions/);
  assert.equal(tools.get('read_message').run({id: 'nope'}).error, 'not found');
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'pending',
  );

  await answer(id, 'decline');
});

await test('long text is split into labelled sections and lines', async () => {
  await post({
    title: 'Report',
    text: '**Verdict:** suspicious\n**Evidence:**\n- `stat` showed **both** files\n- no package owns them\n\n## Next steps\nAsk the owner.',
  });

  const el = (await ctx.page.render()).spec.elements;
  const row = Object.values(el).find(
    e => e.type === 'Row' && e.props.title === 'Report',
  );

  const secs = row.children.map(k => el[k]);
  assert.deepEqual(
    secs.map(s => s.props.label),
    ['Verdict', 'Evidence', 'Next steps'],
  );

  assert.deepEqual(
    secs[1].children.map(k => el[k].props.text),
    ['\u2022 `stat` showed both files', '\u2022 no package owns them'],
  );

  assert.equal(el[secs[2].children[0]].props.text, 'Ask the owner.');
});

await test('archive is free, every delete asks, waiting requests are kept', async () => {
  const all = () => ctx.storage.get('messages');
  const {id: waiting} = await (
    await post({text: 'Still waiting', actions})
  ).json();

  const closed = all().find(m => m.status !== 'pending');
  const before = all().length;

  assert.equal(tools.get('archive_message').run({id: closed.id}).changed, 1);
  assert.ok(
    !tools
      .get('list_inbox')
      .run({})
      .messages.some(m => m.id === closed.id),
  );

  assert.ok(
    tools
      .get('list_inbox')
      .run({include_archived: true})
      .messages.some(m => m.id === closed.id),
  );

  const shown = Object.values((await ctx.page.render()).spec.elements);
  assert.ok(
    shown.some(
      e =>
        e.type === 'Row' &&
        e.props.button === 'Restore' &&
        e.on.press.params.method === 'unarchive',
    ),
  );

  assert.ok(
    shown.some(
      e => e.type === 'Button' && e.props.label === 'Delete this message',
    ),
  );

  assert.equal((await rpc.get('unarchive')({id: closed.id})).restored, 1);
  assert.ok(
    tools
      .get('list_inbox')
      .run({})
      .messages.some(m => m.id === closed.id),
  );

  assert.equal(tools.get('archive_message').run({id: closed.id}).changed, 1);

  confirms = 0;
  confirmAnswer = false;
  assert.equal((await rpc.get('delete')({id: closed.id})).deleted, 0);
  assert.equal(confirms, 1);
  assert.equal(all().length, before);
  confirmAnswer = true;
  assert.equal((await rpc.get('delete')({id: closed.id})).deleted, 1);
  assert.equal(confirms, 2);
  assert.equal((await rpc.get('delete')({id: waiting})).deleted, 0);

  await rpc.get('archive')({});
  assert.ok(
    all()
      .filter(m => m.id !== waiting)
      .every(m => m.archived),
  );

  await rpc.get('clear')();
  assert.equal(confirms, 3);
  assert.deepEqual(
    all().map(m => m.id),
    [waiting],
  );

  await answer(waiting, 'decline');
});

await test('old closed messages are removed by retention', async () => {
  const kept = ctx.storage.get('messages');
  kept[0].received_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const {id} = await (await post({text: 'Fresh'})).json();
  assert.deepEqual(
    ctx.storage.get('messages').map(m => m.id),
    [id],
  );
});

await test('pending request survives a restart and can still expire', async () => {
  const {id} = await (
    await post({text: 'Carry over', actions, expires_in_s: 1})
  ).json();

  await mod.onStop();
  await mod.onStart(ctx);
  await sleep(1300);
  assert.equal(
    ctx.storage.get('messages').find(m => m.id === id).status,
    'expired',
  );
});

await mod.onStop();
receiver.close();
console.log(`\n${passed} passed`);
