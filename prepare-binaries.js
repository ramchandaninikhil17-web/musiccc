/**
 * MusicFlow — Pre-build Binary Installer
 * Ensures yt-dlp binary is downloaded and executable.
 * Pass --strict (e.g. in Docker builds) to fail on download error.
 * Desktop EXE builds are decoupled from npm postinstall (run create-shortcut.ps1 or --desktop).
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const STRICT = process.argv.includes('--strict');
const WITH_DESKTOP = process.argv.includes('--desktop');

async function prepareBinaries() {
  console.log('\n[MusicFlow Build] 🛠️ Preparing background stream binaries...');

  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const binaryName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const binaryPath = path.join(__dirname, binaryName);

  if (fs.existsSync(binaryPath)) {
    console.log(`[MusicFlow Build] ✅ Found existing yt-dlp binary at: ${binaryPath}`);
    if (!isWin) {
      try { fs.chmodSync(binaryPath, '755'); } catch {}
    }
  } else {
    let inPath = false;
    try {
      const version = execSync('yt-dlp --version', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (version) {
        console.log(`[MusicFlow Build] ✅ System yt-dlp found in PATH (version: ${version})`);
        inPath = true;
      }
    } catch {}

    if (!inPath) {
      console.log(`[MusicFlow Build] ⬇️ Downloading latest official yt-dlp binary for platform: ${process.platform}...`);
      let downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
      if (isWin) downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
      else if (isMac) downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';

      await downloadFileWithRedirects(downloadUrl, binaryPath);
      if (!isWin) {
        try { fs.chmodSync(binaryPath, '755'); } catch {}
      }
      console.log(`[MusicFlow Build] ✅ Direct download complete: ${binaryPath}`);
    }
  }

  if (isWin && WITH_DESKTOP) {
    const desktopProj = path.join(__dirname, 'desktop', 'MusicFlow.csproj');
    const desktopOut = path.join(__dirname, 'desktop', 'out');
    const launcherExe = path.join(__dirname, 'MusicFlow.exe');
    if (fs.existsSync(desktopProj)) {
      console.log('[MusicFlow Build] ⚡ Building Lite Desktop MusicFlow.exe...');
      execSync(`dotnet publish "${desktopProj}" -c Release -r win-x64 -o "${desktopOut}"`, { stdio: 'inherit' });
      const outExe = path.join(desktopOut, 'MusicFlow.exe');
      if (fs.existsSync(outExe)) {
        fs.copyFileSync(outExe, launcherExe);
        console.log('[MusicFlow Build] ✅ Lite MusicFlow.exe built successfully!');
      }
    }
  }
}

function downloadFileWithRedirects(url, destPath, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) return reject(new Error('Too many redirects'));
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      return reject(e);
    }
    if (parsed.protocol !== 'https:') {
      return reject(new Error(`Refusing non-HTTPS binary URL: ${url}`));
    }

    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 MusicFlow-Deploy' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        return downloadFileWithRedirects(nextUrl, destPath, redirectCount + 1).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
      }

      const expected = Number(res.headers['content-length']) || 0;
      let received = 0;
      res.on('data', (chunk) => { received += chunk.length; });

      const fileStream = fs.createWriteStream(destPath);
      res.pipe(fileStream);

      res.on('error', (err) => {
        fileStream.destroy();
        fs.unlink(destPath, () => {});
        reject(err);
      });

      fileStream.on('finish', () => {
        fileStream.close(() => {
          if (expected && received < expected) {
            fs.unlink(destPath, () => {});
            return reject(new Error(`Truncated download: got ${received} of ${expected} bytes`));
          }
          if (received === 0) {
            fs.unlink(destPath, () => {});
            return reject(new Error('Downloaded binary was empty'));
          }
          resolve();
        });
      });
      fileStream.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Download timed out'));
    });
    req.on('error', reject);
  });
}

prepareBinaries()
  .then(() => {
    console.log('[MusicFlow Build] 🚀 Binary preparation successfully completed!\n');
    process.exit(0);
  })
  .catch((err) => {
    console.error(`[MusicFlow Build] ⚠️ Warning: Binary preparation encountered note: ${err.message}`);
    process.exit(STRICT ? 1 : 0);
  });
