'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile, spawn, spawnSync } = require('child_process');
const {
  ROOT_DIR,
  DATA_DIR,
  IS_DESKTOP_APP,
  BASE_YTDLP_ARGS,
  YOUTUBE_ANDROID_USER_AGENT,
  ensureDir,
} = require('../config');
const { assertSafeExternalUrl, httpsAgent } = require('../middleware/security');
const { clearMediaCaches } = require('./cache');

const YTDLP_BOOTSTRAP_TIMEOUT_MS = 90000;
const BINARY_DOWNLOAD_TIMEOUT_MS = 60000;

let ytDlpPath = 'yt-dlp';
let ytDlpResolved = false;
let ytDlpBinaryFound = false;
let ytDlpVersion = null;
let ytDlpUpdating = false;
let ytDlpUpdatePromise = null;
let ytDlpLastManualUpdate = 0;
let ytDlpReadyPromise = null;

function getState() {
  return {
    ytDlpPath,
    ytDlpResolved,
    ytDlpBinaryFound,
    ytDlpVersion,
    ytDlpUpdating,
    ytDlpLastManualUpdate,
  };
}

function setYtDlpVersion(v) {
  ytDlpVersion = v || ytDlpVersion;
}

function killChildProcess(proc) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(proc.pid)], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try { proc.kill('SIGTERM'); } catch {}
      });
    } else if (!proc.killed) {
      proc.kill('SIGTERM');
    }
  } catch {}
}

function downloadBinaryDirect(url, destPath, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) return reject(new Error('Too many redirects'));
    let parsed;
    try {
      parsed = assertSafeExternalUrl(url);
    } catch (e) {
      return reject(e);
    }

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      try { fs.unlinkSync(destPath); } catch {}
      reject(err);
    };

    const req = https.get(
      parsed.toString(),
      {
        agent: httpsAgent,
        headers: { 'User-Agent': YOUTUBE_ANDROID_USER_AGENT },
        timeout: BINARY_DOWNLOAD_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsed).toString();
          } catch (e) {
            return fail(e);
          }
          clearTimeout(deadline);
          settled = true;
          return downloadBinaryDirect(nextUrl, destPath, maxRedirects - 1).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return fail(new Error(`Download failed with HTTP ${res.statusCode}`));
        }
        const expected = Number(res.headers['content-length']) || 0;
        let received = 0;
        res.on('data', (chunk) => {
          received += chunk.length;
        });

        const fileStream = fs.createWriteStream(destPath);
        res.pipe(fileStream);

        res.on('error', (err) => {
          fileStream.destroy();
          fail(err);
        });

        fileStream.on('finish', () => {
          fileStream.close(() => {
            if (settled) return;
            if (expected && received < expected) {
              return fail(new Error(`Truncated download: got ${received} of ${expected} bytes`));
            }
            if (received === 0) {
              return fail(new Error('Downloaded binary was empty'));
            }
            settled = true;
            clearTimeout(deadline);
            resolve();
          });
        });

        fileStream.on('error', (err) => fail(err));
      }
    );

    const deadline = setTimeout(() => {
      req.destroy();
      fail(new Error('Binary download timed out'));
    }, BINARY_DOWNLOAD_TIMEOUT_MS + 5000);
    if (deadline.unref) deadline.unref();

    req.on('timeout', () => {
      req.destroy();
      fail(new Error('Binary download socket timeout'));
    });
    req.on('error', fail);
  });
}

async function ensureYtDlp() {
  try {
    const isWin = process.platform === 'win32';
    const binaryName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
    const rootBinary = path.join(ROOT_DIR, binaryName);
    const dataBinary = path.join(DATA_DIR, binaryName);

    for (const candidate of [rootBinary, dataBinary]) {
      if (fs.existsSync(candidate)) {
        if (!isWin) {
          try { fs.chmodSync(candidate, '755'); } catch {}
        }
        cleanupStaleBinaryTempFiles(path.dirname(candidate), binaryName);
        ytDlpPath = candidate;
        ytDlpBinaryFound = true;
        console.log(`[MusicFlow] ✅ yt-dlp binary ready: ${ytDlpPath}`);
        return;
      }
    }

    try {
      const check = spawnSync('yt-dlp', ['--version'], { windowsHide: true });
      if (check && check.status === 0) {
        ytDlpPath = 'yt-dlp';
        ytDlpBinaryFound = true;
        console.log('[MusicFlow] ✅ Using system yt-dlp from PATH');
        return;
      }
    } catch {}

    let downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
    if (isWin) downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
    else if (process.platform === 'darwin') downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';

    const targetDir = (IS_DESKTOP_APP || process.env.MUSICFLOW_DATA_DIR) ? DATA_DIR : ROOT_DIR;
    ensureDir(targetDir);
    cleanupStaleBinaryTempFiles(targetDir, binaryName);
    const targetBinary = path.join(targetDir, binaryName);

    console.log('[MusicFlow] ⬇️ yt-dlp binary not found. Downloading latest official release...');
    await downloadBinaryDirect(downloadUrl, targetBinary);
    if (!isWin) {
      try { fs.chmodSync(targetBinary, '755'); } catch {}
    }
    ytDlpPath = targetBinary;
    ytDlpBinaryFound = true;
    console.log(`[MusicFlow] ✅ Direct download of yt-dlp successful: ${ytDlpPath}`);
  } catch (err) {
    console.warn(`[MusicFlow] ⚠️ yt-dlp is unavailable: ${err.message}`);
    console.warn('[MusicFlow] ⚠️ Search, streaming and downloads will not work until yt-dlp is installed.');
  }
}

function whenYtDlpReady() {
  if (!ytDlpReadyPromise) {
    ytDlpReadyPromise = Promise.race([
      ensureYtDlp(),
      new Promise((resolve) => {
        const t = setTimeout(resolve, YTDLP_BOOTSTRAP_TIMEOUT_MS);
        if (t.unref) t.unref();
      }),
    ])
      .then(() => {
        ytDlpResolved = ytDlpBinaryFound;
      })
      .catch(() => {});
  }
  return ytDlpReadyPromise;
}

function runYtDlp(args, timeout = 60000, baseArgs = BASE_YTDLP_ARGS, signal = null) {
  return whenYtDlpReady().then(
    () =>
      new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          return reject(new Error('Aborted'));
        }
        const fullArgs = [...baseArgs, ...args];
        const child = execFile(
          ytDlpPath,
          fullArgs,
          {
            maxBuffer: 10 * 1024 * 1024,
            timeout,
            windowsHide: true,
            signal: signal || undefined,
          },
          (err, stdout, stderr) => {
            if (err) {
              const details = String(stderr || '').trim();
              if (details) err.message = `${err.message}: ${details}`;
              return reject(err);
            }
            resolve(String(stdout || '').trim());
          }
        );
        if (signal) {
          const onAbort = () => killChildProcess(child);
          signal.addEventListener('abort', onAbort, { once: true });
          child.once('exit', () => signal.removeEventListener('abort', onAbort));
        }
      })
  );
}

function spawnYtDlpStream(args, baseArgs = BASE_YTDLP_ARGS) {
  return spawn(ytDlpPath, [...baseArgs, ...args], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function getYtDlpVersion(timeout = 15000) {
  return whenYtDlpReady().then(
    () =>
      new Promise((resolve) => {
        try {
          execFile(ytDlpPath, ['--version'], { windowsHide: true, timeout }, (err, stdout) => {
            if (err) return resolve(null);
            const v = String(stdout || '').trim().split(/\r?\n/)[0].trim();
            resolve(v || null);
          });
        } catch {
          resolve(null);
        }
      })
  );
}

function cleanupStaleBinaryTempFiles(dirPath, binaryName) {
  try {
    const entries = fs.readdirSync(dirPath);
    const prefixNew = `${binaryName}.new-`;
    const prefixOld = `${binaryName}.old`;
    for (const name of entries) {
      if (name.startsWith(prefixNew) || name === prefixOld) {
        const full = path.join(dirPath, name);
        try { fs.unlinkSync(full); } catch {}
      }
    }
  } catch {}
}

function isPathInsideDir(targetPath, dirPath) {
  const normTarget = process.platform === 'win32' ? path.resolve(targetPath).toLowerCase() : path.resolve(targetPath);
  const normDir = process.platform === 'win32' ? path.resolve(dirPath).toLowerCase() : path.resolve(dirPath);
  const rel = path.relative(normDir, normTarget);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function ourManagedBinary() {
  return (
    path.isAbsolute(ytDlpPath) &&
    (isPathInsideDir(ytDlpPath, ROOT_DIR) || isPathInsideDir(ytDlpPath, DATA_DIR))
  );
}

async function updateYtDlp() {
  if (ytDlpUpdatePromise) {
    return { ok: false, inProgress: true, error: 'An update is already in progress.' };
  }
  ytDlpUpdating = true;

  ytDlpUpdatePromise = (async () => {
    const before = await getYtDlpVersion().catch(() => null);
    try {
      await whenYtDlpReady();

      const runSelfUpdate = () =>
        new Promise((resolve) => {
          try {
            execFile(
              ytDlpPath,
              ['-U'],
              { windowsHide: true, timeout: 180000, maxBuffer: 10 * 1024 * 1024 },
              (err, stdout, stderr) =>
                resolve({ err, out: `${String(stdout || '')}\n${String(stderr || '')}`.trim() })
            );
          } catch (e) {
            resolve({ err: e, out: '' });
          }
        });

      let { err, out } = await runSelfUpdate();
      let method = 'self-update';

      const cannotSelfUpdate = /pip|package manager|not.*(?:updat|self)|cannot update|install/i.test(out || '');
      if ((err || cannotSelfUpdate) && ourManagedBinary()) {
        const isWin = process.platform === 'win32';
        let url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
        if (isWin) url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
        else if (process.platform === 'darwin') url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';

        const tmp = `${ytDlpPath}.new-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        try {
          await downloadBinaryDirect(url, tmp);
          let ok = false;
          try {
            ok = fs.statSync(tmp).size > 1024 * 1024;
          } catch {}
          if (!ok) {
            throw new Error('Downloaded binary looked corrupt');
          }
          if (isWin && fs.existsSync(ytDlpPath)) {
            const backup = `${ytDlpPath}.old`;
            try { if (fs.existsSync(backup)) fs.unlinkSync(backup); } catch {}
            try {
              await fs.promises.rename(ytDlpPath, backup);
              await fs.promises.rename(tmp, ytDlpPath);
              try { await fs.promises.unlink(backup); } catch {}
            } catch (swapErr) {
              if (!fs.existsSync(ytDlpPath) && fs.existsSync(backup)) {
                try { await fs.promises.rename(backup, ytDlpPath); } catch {}
              }
              throw swapErr;
            }
          } else {
            await fs.promises.rename(tmp, ytDlpPath);
          }
          if (!isWin) {
            try { fs.chmodSync(ytDlpPath, '755'); } catch {}
          }
          method = 'redownload';
          err = null;
        } catch (dlErr) {
          try { fs.unlinkSync(tmp); } catch {}
          throw dlErr;
        }
      }

      if (err) {
        return {
          ok: false,
          error: (out || err.message || 'Update failed').slice(0, 400),
          from: before,
          to: before,
        };
      }

      const after = await getYtDlpVersion().catch(() => null);
      ytDlpVersion = after || before;
      clearMediaCaches();
      return {
        ok: true,
        updated: !!(after && before !== after) || method === 'redownload',
        from: before,
        to: after,
        method,
      };
    } catch (e) {
      return {
        ok: false,
        error: (e && e.message ? e.message : 'Update failed').slice(0, 400),
        from: before,
        to: before,
      };
    } finally {
      ytDlpUpdating = false;
      ytDlpUpdatePromise = null;
    }
  })();

  return ytDlpUpdatePromise;
}

function canRunManualUpdate() {
  if (ytDlpUpdating || ytDlpUpdatePromise) return { allowed: false, status: 409, error: 'An update is already running.' };
  if (Date.now() - ytDlpLastManualUpdate < 60 * 1000) {
    return { allowed: false, status: 429, error: 'Updated moments ago. Try again in a minute.' };
  }
  return { allowed: true };
}

function markManualUpdateSucceeded() {
  ytDlpLastManualUpdate = Date.now();
}

function maybeAutoUpdateYtDlp() {
  if (process.env.NODE_ENV === 'test') return;
  if (process.env.MUSICFLOW_NO_AUTOUPDATE === '1') return;
  if (!ourManagedBinary()) return;
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(ytDlpPath).mtimeMs;
  } catch {
    return;
  }
  const STALE_MS = 3 * 24 * 60 * 60 * 1000;
  if (Date.now() - mtimeMs < STALE_MS) return;
  console.log('[MusicFlow] yt-dlp binary looks stale — refreshing in the background so video resolutions stay available…');
  updateYtDlp()
    .then((r) => {
      if (r.ok) console.log(`[MusicFlow] ✅ yt-dlp auto-update: ${r.from || '?'} → ${r.to || '?'} (${r.method})`);
      else console.warn(`[MusicFlow] ⚠️ yt-dlp auto-update skipped: ${r.error}`);
    })
    .catch(() => {});
}

module.exports = {
  getState,
  setYtDlpVersion,
  killChildProcess,
  whenYtDlpReady,
  runYtDlp,
  spawnYtDlpStream,
  getYtDlpVersion,
  updateYtDlp,
  canRunManualUpdate,
  markManualUpdateSucceeded,
  maybeAutoUpdateYtDlp,
};
