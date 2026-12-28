'use strict';

const fs = require('fs');
const path = require('path');
const { TEMP_DOWNLOADS_DIR, FFMPEG_PATH, BASE_YTDLP_ARGS, ensureDir } = require('../config');
const { writeStoredZip } = require('../zip');
const { mapConcurrent } = require('./cache');
const { getState, runYtDlp } = require('./ytdlp');
const { buildTrackFilename, dedupeEntryNames, findDownloadOutput } = require('./searchHelpers');
const { verifyMediaFile } = require('./streamHealth');

const MAX_CONCURRENT_DOWNLOADS = 3;
const MAX_BATCH_CONCURRENCY = 2;
const MAX_PLAYLIST_TRACKS = 50;
const JOB_RETENTION_MS = 30 * 60 * 1000;
const MAX_JOBS = 20;

let activeDownloadCount = 0;
const downloadSlotWaiters = [];
const playlistJobs = new Map();

function getActiveDownloadCount() {
  return activeDownloadCount;
}

function tryReserveInteractiveSlot() {
  if (activeDownloadCount >= MAX_CONCURRENT_DOWNLOADS) return false;
  activeDownloadCount++;
  return true;
}

function releaseDownloadSlot() {
  activeDownloadCount = Math.max(0, activeDownloadCount - 1);
  if (downloadSlotWaiters.length && activeDownloadCount < MAX_CONCURRENT_DOWNLOADS) {
    const next = downloadSlotWaiters.shift();
    activeDownloadCount++;
    next();
  }
}

function acquireDownloadSlot(signal = null) {
  if (signal && signal.aborted) {
    return Promise.resolve(false);
  }
  if (activeDownloadCount < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloadCount++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const onWait = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    };
    const onAbort = () => {
      const idx = downloadSlotWaiters.indexOf(onWait);
      if (idx !== -1) downloadSlotWaiters.splice(idx, 1);
      resolve(false);
    };
    downloadSlotWaiters.push(onWait);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function cleanStaleDownloads() {
  ensureDir(TEMP_DOWNLOADS_DIR);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  let files = [];
  try {
    files = fs.readdirSync(TEMP_DOWNLOADS_DIR);
  } catch (err) {
    console.warn('[Download Cleanup]', err.message);
    return;
  }
  for (const file of files) {
    try {
      const filePath = path.join(TEMP_DOWNLOADS_DIR, file);
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs >= cutoff) continue;
      if (stat.isDirectory()) fs.rmSync(filePath, { recursive: true, force: true });
      else fs.unlinkSync(filePath);
    } catch {}
  }
}

cleanStaleDownloads();

function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of playlistJobs) {
    if (now - job.touchedAt < JOB_RETENTION_MS && playlistJobs.size <= MAX_JOBS) continue;
    if (job.status === 'downloading' || job.status === 'zipping' || job.status === 'queued') continue;
    try { if (job.zipPath && fs.existsSync(job.zipPath)) fs.unlinkSync(job.zipPath); } catch {}
    try { if (job.workDir && fs.existsSync(job.workDir)) fs.rmSync(job.workDir, { recursive: true, force: true }); } catch {}
    playlistJobs.delete(id);
  }
}

const pruneTimer = setInterval(pruneJobs, 5 * 60 * 1000);
if (pruneTimer.unref) pruneTimer.unref();

async function transcodeTrack(videoId, workDir, index, signal) {
  const prefix = path.join(workDir, `t${String(index).padStart(3, '0')}_${videoId}`);
  const dlArgs = [
    '--ffmpeg-location', FFMPEG_PATH,
    '--no-part',
    '--no-progress',
    '-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
    '-x', '--audio-format', 'mp3',
    '--audio-quality', '192K',
    '-o', `${prefix}.%(ext)s`,
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
  try {
    await runYtDlp(dlArgs, 240000, BASE_YTDLP_ARGS, signal);
    const target = findDownloadOutput(prefix) || `${prefix}.mp3`;
    if (!fs.existsSync(target)) return null;
    const integrity = verifyMediaFile(target, { isVideo: false });
    if (!integrity.ok) {
      console.warn('[Playlist DL] Integrity check failed:', videoId, integrity.reason);
      return null;
    }
    return target;
  } catch (err) {
    if (!signal?.aborted) {
      console.error('[Playlist DL]', videoId, err.message);
    }
    return null;
  }
}

async function runPlaylistJob(job) {
  job.status = 'downloading';
  const done = [];

  await mapConcurrent(job.tracks, MAX_BATCH_CONCURRENCY, async (track, i) => {
    if (job.cancelled) return null;

    const acquired = await acquireDownloadSlot(job.abortController.signal);
    if (!acquired) return null;
    if (job.cancelled) {
      releaseDownloadSlot();
      return null;
    }

    job.current = track.title || track.id;
    job.touchedAt = Date.now();
    try {
      const file = await transcodeTrack(track.id, job.workDir, i, job.abortController.signal);
      if (file && !job.cancelled) {
        done.push({ path: file, name: `${buildTrackFilename(track.title, track.artist, track.id)}.mp3`, index: i });
        job.completed++;
      } else if (!job.cancelled) {
        job.failed++;
        job.failedTitles.push(track.title || track.id);
      }
    } finally {
      releaseDownloadSlot();
      job.touchedAt = Date.now();
    }
    return null;
  });

  if (job.cancelled) {
    job.status = 'cancelled';
    try { fs.rmSync(job.workDir, { recursive: true, force: true }); } catch {}
    return;
  }

  if (!done.length) {
    job.status = 'error';
    job.error = 'None of the tracks could be downloaded.';
    try { fs.rmSync(job.workDir, { recursive: true, force: true }); } catch {}
    return;
  }

  job.status = 'zipping';
  job.current = 'Building archive';
  job.touchedAt = Date.now();
  try {
    done.sort((a, b) => a.index - b.index);
    dedupeEntryNames(done);
    job.zipPath = path.join(TEMP_DOWNLOADS_DIR, `${job.id}.zip`);
    job.zipSize = await writeStoredZip(done, job.zipPath);
    if (job.cancelled) {
      try { if (fs.existsSync(job.zipPath)) fs.unlinkSync(job.zipPath); } catch {}
      job.zipPath = null;
      job.status = 'cancelled';
    } else {
      job.status = 'ready';
    }
  } catch (err) {
    console.error('[Playlist Zip]', err.message);
    job.status = 'error';
    job.error = 'Failed to build the archive.';
    try { if (job.zipPath && fs.existsSync(job.zipPath)) fs.unlinkSync(job.zipPath); } catch {}
  } finally {
    try { fs.rmSync(job.workDir, { recursive: true, force: true }); } catch {}
    job.current = null;
    job.touchedAt = Date.now();
  }
}

module.exports = {
  MAX_CONCURRENT_DOWNLOADS,
  MAX_PLAYLIST_TRACKS,
  playlistJobs,
  getActiveDownloadCount,
  tryReserveInteractiveSlot,
  releaseDownloadSlot,
  pruneJobs,
  runPlaylistJob,
  getYtDlpPath: () => getState().ytDlpPath,
};
