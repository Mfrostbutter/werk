import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {McpInfisicalStatus} from '@n8n-werk/protocol';

import {
  infisicalConnection,
  infisicalFields,
  infisicalStatusLine,
  secretSourceText,
} from '../src/renderer/src/features/mcp/infisical-form';

const status: McpInfisicalStatus = {
  configured: true,
  connected: true,
  hasClientSecret: true,
  siteUrl: 'https://secrets.example.com',
  clientId: 'client-1',
  projectId: 'project-1',
  environment: 'prod',
  paths: ['/', '/mcp'],
  recursive: true,
  refreshMinutes: 15,
  secretCount: 2,
  lastRefreshAt: 1000,
  lastError: null,
  conflicts: [],
  skipped: 0,
  sources: {},
};

test('the form starts from the saved connection with an empty client secret', () => {
  assert.deepEqual(infisicalFields(status), {
    siteUrl: 'https://secrets.example.com',
    clientId: 'client-1',
    clientSecret: '',
    projectId: 'project-1',
    environment: 'prod',
    paths: '/, /mcp',
    recursive: true,
    refreshMinutes: '15',
  });

  assert.deepEqual(infisicalFields(null), {
    siteUrl: '',
    clientId: '',
    clientSecret: '',
    projectId: '',
    environment: '',
    paths: '/',
    recursive: false,
    refreshMinutes: '5',
  });
});

test('the typed fields become a connection, keeping the saved client secret when none is typed', () => {
  const fields = infisicalFields(status);
  assert.deepEqual(infisicalConnection(fields, true), {
    connection: {
      siteUrl: 'https://secrets.example.com',
      clientId: 'client-1',
      projectId: 'project-1',
      environment: 'prod',
      paths: ['/', '/mcp'],
      recursive: true,
      refreshMinutes: 15,
    },
  });

  const typed = infisicalConnection(
    {...fields, clientSecret: 'new-secret', paths: ' '},
    true,
  );

  assert.ok('connection' in typed);
  assert.equal(typed.connection.clientSecret, 'new-secret');
  assert.deepEqual(typed.connection.paths, ['/']);
});

test('what is missing is named before anything is sent', () => {
  const fields = infisicalFields(status);

  const missing = (extra: Partial<typeof fields>, saved = true) => {
    const result = infisicalConnection({...fields, ...extra}, saved);

    return 'missing' in result ? result.missing : null;
  };

  assert.equal(missing({siteUrl: ' '}), 'Enter the site URL.');
  assert.equal(missing({clientId: ''}), 'Enter the client ID.');
  assert.equal(missing({projectId: ''}), 'Enter the project ID.');
  assert.equal(missing({environment: ''}), 'Enter the environment.');
  assert.equal(missing({}, false), 'Enter the client secret.');
  assert.equal(missing({clientSecret: 'typed'}, false), null);

  for (const refreshMinutes of ['0', '1441', '1.5', 'soon', ''])
    assert.match(missing({refreshMinutes}) ?? '', /whole number of minutes/);
});

test('the status line gives the count, the age and what was left out', () => {
  const age = (ms: number) => (ms === 1000 ? '3m' : 'now');

  assert.equal(
    infisicalStatusLine({...status, configured: false}, age),
    'Not connected.',
  );

  assert.equal(infisicalStatusLine(status, age), '2 secrets · read 3m ago.');
  assert.equal(
    infisicalStatusLine({...status, secretCount: 1, lastRefreshAt: 5}, age),
    '1 secret · read just now.',
  );

  assert.equal(
    infisicalStatusLine({...status, secretCount: 0, lastRefreshAt: null}, age),
    '0 secrets · not read yet.',
  );

  assert.equal(
    infisicalStatusLine(
      {...status, skipped: 1, conflicts: ['API_TOKEN', 'OTHER']},
      age,
    ),
    "2 secrets · read 3m ago · 1 key skipped for a name that can't be written as ${NAME} · in more than one path, first path used: API_TOKEN, OTHER.",
  );
});

test('a secret row says where its value comes from', () => {
  assert.equal(secretSourceText(undefined), 'Saved');
  assert.equal(secretSourceText('local'), 'Saved');
  assert.equal(secretSourceText('infisical'), 'From Infisical');
  assert.equal(
    secretSourceText('both'),
    'Saved here too; the Infisical value is used',
  );
});
