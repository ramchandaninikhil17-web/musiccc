'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR, USER_DATA_FILE, ARCHIVES_DIR, BACKUPS_DIR, ensureDir } = require('../config');

const SCHEMA_VERSION = 1;
const MAX_ARCHIVES = 20;
const MAX_BACKUPS = 7;
const DANGEROUS_KEYS = ['__proto__', 'constructor', 'prototype'];

let userDataWriteChain = Promise.resolve();

function scrubSecrets(obj, seen = new WeakSet()) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return obj;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) scrubSecrets(item, seen);
    return obj;
  }
  for (const dangerous of DANGEROUS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(obj, dangerous)) {
      Reflect.deleteProperty(obj, dangerous);
    }
  }
  delete obj.geminiApiKey;
  for (const key of Object.keys(obj)) {
    if (obj[key] && typeof obj[key] === 'object') {
      scrubSecrets(obj[key], seen);
    }
  }
  return obj;
}

function rotateDailyBackup(serializedJson) {
  try {
    ensureDir(BACKUPS_DIR);
    const day = new Date().toISOString().slice(0, 10);
    const backupFile = path.join(BACKUPS_DIR, `userData-${day}.json`);
    if (!fs.existsSync(backupFile)) {
      fs.writeFileSync(backupFile, serializedJson, 'utf8');
      const backups = fs.readdirSync(BACKUPS_DIR)
        .filter((f) => f.startsWith('userData-') && f.endsWith('.json'))
        .sort()
        .reverse();
      for (const old of backups.slice(MAX_BACKUPS)) {
        try { fs.unlinkSync(path.join(BACKUPS_DIR, old)); } catch {}
      }
    }
  } catch {
    // Non-fatal backup failure
  }
}

function tryRecoverFromBackup() {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) return null;
    const backups = fs.readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('userData-') && f.endsWith('.json'))
      .sort()
      .reverse();
    for (const file of backups) {
      const fullPath = path.join(BACKUPS_DIR, file);
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          scrubSecrets(parsed);
          if (!parsed.schemaVersion) parsed.schemaVersion = SCHEMA_VERSION;
          return { data: parsed, backupFile: file };
        }
      } catch {
        // Try next older backup
      }
    }
  } catch {}
  return null;
}

function quarantineCorruptFile(filePath) {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const corruptPath = `${filePath}.corrupt-${stamp}`;
    fs.renameSync(filePath, corruptPath);
    return path.basename(corruptPath);
  } catch {
    return null;
  }
}

async function readUserData() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(USER_DATA_FILE)) {
    return { schemaVersion: SCHEMA_VERSION };
  }
  let parsed;
  try {
    const raw = await fs.promises.readFile(USER_DATA_FILE, 'utf8');
    parsed = JSON.parse(raw || '{}');
  } catch (err) {
    console.warn('[UserData] Corrupt userData.json detected:', err.message);
    const quarantined = quarantineCorruptFile(USER_DATA_FILE);
    const recovered = tryRecoverFromBackup();
    if (recovered) {
      try {
        const tmpFile = `${USER_DATA_FILE}.${process.pid}.recover.tmp`;
        await fs.promises.writeFile(tmpFile, JSON.stringify(recovered.data, null, 2), 'utf8');
        await fs.promises.rename(tmpFile, USER_DATA_FILE);
      } catch {}
      return {
        ...recovered.data,
        recoveredFromBackup: recovered.backupFile,
        quarantinedFile: quarantined,
      };
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      recoveredFromCorrupt: true,
      quarantinedFile: quarantined,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { schemaVersion: SCHEMA_VERSION };
  }
  scrubSecrets(parsed);
  if (!parsed.schemaVersion) parsed.schemaVersion = SCHEMA_VERSION;
  return parsed;
}

function saveUserData(patch) {
  const run = async () => {
    ensureDir(DATA_DIR);
    let current = {};
    try {
      if (fs.existsSync(USER_DATA_FILE)) {
        current = JSON.parse((await fs.promises.readFile(USER_DATA_FILE, 'utf8')) || '{}');
      }
    } catch (e) {
      console.warn('[UserData] Existing file corrupt on save, quarantining and attempting backup recovery:', e.message);
      quarantineCorruptFile(USER_DATA_FILE);
      const recovered = tryRecoverFromBackup();
      current = recovered ? recovered.data : {};
    }
    if (!current || typeof current !== 'object' || Array.isArray(current)) current = {};

    scrubSecrets(current);
    const safePatch = scrubSecrets(JSON.parse(JSON.stringify(patch)));

    const updated = {
      ...current,
      ...safePatch,
      schemaVersion: SCHEMA_VERSION,
      lastSaved: new Date().toISOString(),
    };

    const serialized = JSON.stringify(updated, null, 2);
    const tmpFile = `${USER_DATA_FILE}.${process.pid}.tmp`;
    try {
      await fs.promises.writeFile(tmpFile, serialized, 'utf8');
      await fs.promises.rename(tmpFile, USER_DATA_FILE);
    } catch (writeErr) {
      try { await fs.promises.unlink(tmpFile); } catch {}
      throw writeErr;
    }
    rotateDailyBackup(serialized);
    return updated.lastSaved;
  };

  const result = userDataWriteChain.then(run, run);
  userDataWriteChain = result.catch(() => {});
  return result;
}

async function archiveSession(sessionData) {
  ensureDir(ARCHIVES_DIR);
  const safeData = scrubSecrets(JSON.parse(JSON.stringify(sessionData)));
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomUUID().slice(0, 6);
  const archiveFile = path.join(ARCHIVES_DIR, `session_${timestamp}_${suffix}.json`);
  const archivePayload = {
    schemaVersion: SCHEMA_VERSION,
    archivedAt: new Date().toISOString(),
    ...safeData,
  };
  scrubSecrets(archivePayload);

  await fs.promises.writeFile(archiveFile, JSON.stringify(archivePayload, null, 2), 'utf8');

  try {
    const files = fs.readdirSync(ARCHIVES_DIR)
      .filter((f) => f.startsWith('session_') && f.endsWith('.json'))
      .sort()
      .reverse();
    for (const old of files.slice(MAX_ARCHIVES)) {
      try { fs.unlinkSync(path.join(ARCHIVES_DIR, old)); } catch {}
    }
  } catch {}

  return path.basename(archiveFile);
}

module.exports = {
  SCHEMA_VERSION,
  scrubSecrets,
  readUserData,
  saveUserData,
  archiveSession,
};
