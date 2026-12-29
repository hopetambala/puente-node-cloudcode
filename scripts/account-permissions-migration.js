/* eslint-disable no-console */
/**
 * Empties the shared `admin` role and removes write entries from role objects,
 * so accounts created before the signup change are protected without rewriting
 * them. See cloud/src/services/migrations/account-permissions.js.
 *
 * Dry run by default: prints what it would change and writes nothing.
 * APPLY=1 first saves a backup file (BACKUP_DIR, default the current folder),
 * then writes exactly what that run's plan listed.
 * RESTORE=<backup file> puts the role members and role permissions back.
 *
 * EXPECT_APP_HASH is required: the first 8 hex of sha1(app id) of the app you
 * mean to touch (staging f7e6fde6, production 07059151). The script refuses to
 * run when the keys point anywhere else. This repo's .env.prod holds STAGING
 * keys, so check the hash, not the file name.
 *
 *   PARSE_APP_ID=… PARSE_MASTER_KEY=… PARSE_SERVER_URL=… \
 *   EXPECT_APP_HASH=f7e6fde6 node scripts/account-permissions-migration.js
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Parse } = require('parse/node');
const migration = require('../cloud/src/services/migrations/account-permissions');

const {
  PARSE_APP_ID, PARSE_MASTER_KEY, EXPECT_APP_HASH, APPLY, RESTORE,
} = process.env;
const PARSE_SERVER_URL = (process.env.PARSE_SERVER_URL || '').replace(/\/+$/, '');
const BACKUP_DIR = process.env.BACKUP_DIR || process.cwd();

const appHash = (id) => crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 8);

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const summary = (plan) => ({
  sharedAdminMembers: plan.sharedAdminMembers.length,
  rolesWithWriters: plan.roles.map((r) => `${r.name} (${r.writers.join(', ')})`),
  classPermissionsNamingAdmin: plan.classPermissionsNamingAdmin
    .map((p) => `${p.className}.${p.operation}`),
});

(async () => {
  if (!PARSE_APP_ID || !PARSE_MASTER_KEY || !PARSE_SERVER_URL) {
    fail('Set PARSE_APP_ID, PARSE_MASTER_KEY and PARSE_SERVER_URL.');
  }
  if (!EXPECT_APP_HASH) fail('Set EXPECT_APP_HASH to the app you mean to touch.');
  const hash = appHash(PARSE_APP_ID);
  if (hash !== EXPECT_APP_HASH) {
    fail(`These keys are for app ${hash}, not ${EXPECT_APP_HASH}. Nothing was read or written.`);
  }

  Parse.initialize(PARSE_APP_ID, undefined, PARSE_MASTER_KEY);
  Parse.serverURL = PARSE_SERVER_URL;
  global.Parse = Parse;

  if (RESTORE) {
    const saved = JSON.parse(fs.readFileSync(RESTORE, 'utf8'));
    if (saved.app !== hash) fail(`${RESTORE} is a backup of app ${saved.app}, not ${hash}.`);
    await migration.restore({ Parse, backup: saved.backup });
    console.log(`App ${hash}. Restored ${saved.backup.sharedAdminMembers.length} member(s) and `
      + `${Object.keys(saved.backup.roleAcls).length} role permission(s) from ${RESTORE}.`);
    return;
  }

  console.log(`App ${hash}. ${APPLY === '1' ? 'APPLYING' : 'Dry run: nothing will be written.'}`);
  const plan = await migration.plan({ Parse });
  console.log(JSON.stringify(summary(plan), null, 2));

  if (APPLY !== '1') return;

  const file = path.join(BACKUP_DIR,
    `account-permissions-backup-${hash}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const backup = await migration.backupFor({ Parse, plan });
  fs.writeFileSync(file, JSON.stringify({ app: hash, backup }, null, 2));
  console.log(`Backup saved to ${file}. Undo with RESTORE=${file}`);

  const result = await migration.apply({ Parse, plan });
  if (result.sharedAdminKeptBecause) console.log(`Shared role kept: ${result.sharedAdminKeptBecause}`);

  const after = await migration.plan({ Parse });
  console.log('After:', JSON.stringify(summary(after), null, 2));
})().catch((error) => fail(error.stack || String(error)));
