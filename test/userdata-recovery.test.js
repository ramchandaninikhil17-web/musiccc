'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err.message}`);
  }
}

(async () => {
  console.log('\n=== UserData Persistence & Recovery Tests ===\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicflow-ud-'));
  process.env.MUSICFLOW_DATA_DIR = tmpDir;

  // Clear cached config/store so they bind to tmpDir
  delete require.cache[require.resolve('../lib/config')];
  delete require.cache[require.resolve('../lib/store/userData')];
  const { USER_DATA_FILE, BACKUPS_DIR, ensureDir: ensureDirSafe } = require('../lib/config');
  const { readUserData, saveUserData, scrubSecrets } = require('../lib/store/userData');

  await test('readUserData returns default schema when file does not exist', async () => {
    const data = await readUserData();
    assert.strictEqual(data.schemaVersion, 1);
  });

  await test('saveUserData persists data and creates daily backup', async () => {
    const ts = await saveUserData({ likes: [{ id: 'abc12345678', title: 'Test Song' }], geminiApiKey: 'SECRET_SHOULD_STRIP' });
    assert.ok(ts);
    const data = await readUserData();
    assert.strictEqual(data.likes.length, 1);
    assert.strictEqual(data.geminiApiKey, undefined);
    const backups = fs.readdirSync(BACKUPS_DIR).filter((f) => f.startsWith('userData-'));
    assert.ok(backups.length >= 1, 'Expected at least one daily backup');
  });

  await test('scrubSecrets removes prototype-pollution keys and geminiApiKey deeply', () => {
    const payload = JSON.parse('{"a":1,"geminiApiKey":"secret","nested":{"__proto__":{"polluted":true},"constructor":"bad","geminiApiKey":"nestedSecret"}}');
    scrubSecrets(payload);
    assert.strictEqual(payload.geminiApiKey, undefined);
    assert.strictEqual(payload.nested.geminiApiKey, undefined);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(payload.nested, '__proto__'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(payload.nested, 'constructor'), false);
  });

  await test('readUserData recovers from corrupted JSON using latest valid backup', async () => {
    fs.writeFileSync(USER_DATA_FILE, '{corrupt json!!!', 'utf8');
    const recovered = await readUserData();
    assert.ok(recovered.recoveredFromBackup, 'Should indicate backup recovery');
    assert.ok(recovered.quarantinedFile, 'Should quarantine corrupt file');
    assert.strictEqual(recovered.likes.length, 1);
    assert.strictEqual(recovered.likes[0].id, 'abc12345678');
    // Verify file on disk was restored to valid JSON
    const reread = await readUserData();
    assert.strictEqual(reread.likes.length, 1);
  });

  await test('readUserData recovers gracefully when both primary and backups are missing/corrupt', async () => {
    for (const f of fs.readdirSync(BACKUPS_DIR)) {
      fs.writeFileSync(path.join(BACKUPS_DIR, f), '{also corrupt', 'utf8');
    }
    fs.writeFileSync(USER_DATA_FILE, 'not-json', 'utf8');
    const recovered = await readUserData();
    assert.strictEqual(recovered.recoveredFromCorrupt, true);
    assert.strictEqual(recovered.schemaVersion, 1);
  });

  await test('saveUserData recovers from corrupt primary file using backup instead of wiping data', async () => {
    fs.writeFileSync(USER_DATA_FILE, '{"likes":[{"id":"keep1234567","title":"Backed Up"}]}', 'utf8');
    ensureDirSafe(BACKUPS_DIR);
    fs.writeFileSync(path.join(BACKUPS_DIR, 'userData-2099-01-01.json'), '{"likes":[{"id":"keep1234567","title":"Backed Up"}]}', 'utf8');
    fs.writeFileSync(USER_DATA_FILE, '{broken json on write', 'utf8');
    await saveUserData({ theme: 'oled' });
    const after = await readUserData();
    assert.strictEqual(after.theme, 'oled');
    assert.ok(Array.isArray(after.likes) && after.likes.length === 1 && after.likes[0].id === 'keep1234567', 'Backup likes should be preserved on save after corruption');
  });

  await test('concurrent saveUserData calls serialize cleanly without losing keys', async () => {
    await Promise.all([
      saveUserData({ keyA: 'valA' }),
      saveUserData({ keyB: 'valB' }),
      saveUserData({ keyC: 'valC' }),
    ]);
    const finalData = await readUserData();
    assert.strictEqual(finalData.keyA, 'valA');
    assert.strictEqual(finalData.keyB, 'valB');
    assert.strictEqual(finalData.keyC, 'valC');
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nUserData recovery tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
