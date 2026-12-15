'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function loadVersionInfo() {
  const fallback = {
    version: '4.0.0-OLEDPro',
    semver: '4.0.0',
    versionCode: 400,
    buildDate: '2026-12-15',
  };
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'version.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: String(parsed.version || fallback.version),
      semver: String(parsed.semver || fallback.semver),
      versionCode: Number(parsed.versionCode) || fallback.versionCode,
      buildDate: String(parsed.buildDate || fallback.buildDate),
    };
  } catch {
    return fallback;
  }
}

const VERSION_INFO = loadVersionInfo();

const IS_DESKTOP_APP = process.env.MUSICFLOW_LITE_DESKTOP === '1';
const RUNNING_ON_CLOUD = !!(
  process.env.RENDER ||
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.VERCEL ||
  process.env.FLY_APP_NAME ||
  process.env.DYNO
);

const parsedPort = parseInt(process.env.PORT || '3000', 10);
const INITIAL_PORT = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
const HOST = process.env.HOST || (IS_DESKTOP_APP ? '127.0.0.1' : '0.0.0.0');
const MAX_SEARCH_LENGTH = 160;

function resolveDataDir() {
  if (process.env.MUSICFLOW_DATA_DIR && process.env.MUSICFLOW_DATA_DIR.trim()) {
    return path.resolve(process.env.MUSICFLOW_DATA_DIR.trim());
  }
  if (IS_DESKTOP_APP && process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'MusicFlow');
  }
  return path.join(ROOT_DIR, 'data');
}

const DATA_DIR = resolveDataDir();
const USER_DATA_FILE = path.join(DATA_DIR, 'userData.json');
const ARCHIVES_DIR = path.join(DATA_DIR, 'archives');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');
const TEMP_DOWNLOADS_DIR = process.env.MUSICFLOW_TEMP_DIR
  ? path.resolve(process.env.MUSICFLOW_TEMP_DIR)
  : (IS_DESKTOP_APP || process.env.MUSICFLOW_DATA_DIR
      ? path.join(DATA_DIR, 'temp_downloads')
      : path.join(ROOT_DIR, 'temp_downloads'));

function ensureDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
  } catch (e) {
    console.warn(`[MusicFlow] ⚠️ Could not create directory ${dirPath}: ${e.message}`);
  }
}

ensureDir(DATA_DIR);
ensureDir(TEMP_DOWNLOADS_DIR);

// Resolve ffmpeg binary: explicit override -> ffmpeg-static -> system PATH
function resolveFfmpegPath() {
  let candidate = process.env.FFMPEG_PATH || process.env.MUSICFLOW_FFMPEG || null;
  if (candidate && candidate !== 'ffmpeg' && !fs.existsSync(candidate)) {
    console.warn(`[MusicFlow] ⚠️ FFMPEG_PATH set but not found: ${candidate}`);
    candidate = null;
  }
  if (!candidate) {
    try {
      candidate = require('ffmpeg-static');
    } catch {
      candidate = null;
    }
  }
  if (!candidate || !fs.existsSync(candidate)) {
    const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { windowsHide: true });
    if (check && check.status === 0 && check.stdout) {
      candidate = check.stdout.toString().trim().split(/\r?\n/)[0];
      console.log(`[MusicFlow] ✅ Using system ffmpeg: ${candidate}`);
    } else {
      candidate = 'ffmpeg';
      console.warn('[MusicFlow] ⚠️ ffmpeg-static not found, falling back to system ffmpeg');
    }
  }
  return candidate;
}

const FFMPEG_PATH = resolveFfmpegPath();

// TLS certificate verification is ON by default. To test against a corporate
// MITM proxy or local test interceptor, explicitly set MUSICFLOW_INSECURE_TLS=1.
const INSECURE_TLS = process.env.MUSICFLOW_INSECURE_TLS === '1';

const BASE_YTDLP_ARGS = [
  '--geo-bypass',
  ...(INSECURE_TLS ? ['--no-check-certificates'] : []),
  '--no-playlist',
  '--js-runtimes', 'node',
];

const VIDEO_YTDLP_ARGS = [
  '--geo-bypass',
  ...(INSECURE_TLS ? ['--no-check-certificates'] : []),
  '--no-playlist',
  '--js-runtimes', 'node',
];

const YOUTUBE_ANDROID_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

module.exports = {
  ROOT_DIR,
  VERSION_INFO,
  IS_DESKTOP_APP,
  RUNNING_ON_CLOUD,
  INITIAL_PORT,
  HOST,
  MAX_SEARCH_LENGTH,
  DATA_DIR,
  USER_DATA_FILE,
  ARCHIVES_DIR,
  BACKUPS_DIR,
  RUNTIME_FILE,
  TEMP_DOWNLOADS_DIR,
  FFMPEG_PATH,
  INSECURE_TLS,
  BASE_YTDLP_ARGS,
  VIDEO_YTDLP_ARGS,
  YOUTUBE_ANDROID_USER_AGENT,
  ensureDir,
};
