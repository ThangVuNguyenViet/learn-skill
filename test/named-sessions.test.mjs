import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getVaultPath, listVaultAccounts, readVault, writeVault } from '../skills/learn/scripts/session-vault.mjs';

const origin = 'https://x.com';
const state = (value) => ({ storageState: { cookies: [{ name: 'auth_token', value, domain: '.x.com', path: '/' }], origins: [] } });

test('named accounts keep separate sessions for the same site', () => {
  const learnSkillHome = mkdtempSync(join(tmpdir(), 'learn-'));
  const opts = { learnSkillHome, profile: 'personal' };
  writeVault(origin, state('default'), opts);
  const a = writeVault(origin, state('alpha'), { ...opts, account: 'alpha' });
  writeVault(origin, state('beta'), { ...opts, account: 'Beta' });

  assert.notEqual(getVaultPath(origin, opts), a.path);
  assert.equal(readVault(origin, opts).storageState.cookies[0].value, 'default');
  assert.equal(readVault(origin, { ...opts, account: 'alpha' }).storageState.cookies[0].value, 'alpha');
  assert.equal(readVault(origin, { ...opts, account: 'beta' }).storageState.cookies[0].value, 'beta');
  assert.equal(readVault(origin, { ...opts, account: 'beta' }).account, 'beta');
  assert.deepEqual(listVaultAccounts(origin, opts), ['alpha', 'beta']);
  assert.equal(statSync(a.path).mode & 0o777, 0o600);
});

test('a missing account reads as nothing and a bad name is refused', () => {
  const learnSkillHome = mkdtempSync(join(tmpdir(), 'learn-'));
  assert.equal(readVault(origin, { learnSkillHome, account: 'nobody' }), null);
  assert.throws(() => getVaultPath(origin, { learnSkillHome, account: '../escape' }), /Invalid account name/);
});

test('the environment variable picks the account for code that passes no option', () => {
  const learnSkillHome = mkdtempSync(join(tmpdir(), 'learn-'));
  process.env.LEARN_SKILL_ACCOUNT = 'gamma';
  try {
    const { path } = writeVault(origin, state('gamma'), { learnSkillHome });
    assert.match(path, /https-x\.com@gamma\.json$/);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).storageState.cookies[0].value, 'gamma');
  } finally {
    delete process.env.LEARN_SKILL_ACCOUNT;
  }
});
