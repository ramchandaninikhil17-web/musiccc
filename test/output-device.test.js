#!/usr/bin/env node
'use strict';

/*
 * Audio output routing (Settings -> Output Device / AudioOutputManager).
 *
 * Runs the REAL AudioOutputManager extracted from public/js/app.js against
 * fake DOM elements, fake navigator.mediaDevices, a fake <audio> element,
 * a fake EqualizerManager.audioCtx, and Storage stubs.
 *
 * Replaces stale OutputDeviceManager assertions with AudioOutputManager tests
 * matching the current UI (#settingAudioDevice, #audioDeviceTestBtn, etc.).
 *
 * Run: node test/output-device.test.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failures = 0;
const check = (label, cond, detail) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { failures++; console.log(`  FAIL  ${label}${detail !== undefined ? ` — ${detail}` : ''}`); }
};
const section = (t) => console.log(`\n${t}`);

/* ---------- extract real AudioOutputManager from app.js --------------- */
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8').replace(/\r\n/g, '\n');

function extract(re) {
  const m = re.exec(src);
  if (!m) throw new Error(`could not find ${re} in app.js`);
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(m.index, i);
}

const code = [
  extract(/\n  function esc\s*\(/),
  extract(/\n  const AudioOutputManager = \{/),
].join('\n\n');
console.log(`Extracted AudioOutputManager + esc (${code.split('\n').length} lines) from app.js`);

/* ---------- minimal DOM + Web API stubs ------------------------------- */
function makeElement(tag = 'div') {
  const listeners = {};
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    options: [],
    selectedIndex: 0,
    value: 'default',
    disabled: false,
    textContent: '',
    innerHTML: '',
    style: {},
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: (c) => classes.has(c),
    },
    set innerHTML(v) {
      this._html = v;
      if (v === '') {
        this.children = [];
        this.options = [];
      }
    },
    get innerHTML() { return this._html || ''; },
    appendChild(child) {
      this.children.push(child);
      if (child.tagName === 'OPTION') {
        this.options.push(child);
        if (child.selected) {
          this.selectedIndex = this.options.length - 1;
          this.value = child.value;
        }
      }
      return child;
    },
    querySelector() { return null; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    async fire(type, ev) {
      for (const fn of (listeners[type] || [])) await fn(ev || { target: this });
    },
  };
  return el;
}

function makeEnv({ sinkSupported = true, savedDeviceId = 'default', savedLabel = 'System Default Output', initialDevices = [] } = {}) {
  const store = {
    audioOutputDeviceId: savedDeviceId,
    audioOutputDeviceLabel: savedLabel,
  };
  const Storage = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => { store[k] = v; },
  };
  const els = {
    '#settingAudioDevice': makeElement('select'),
    '#audioDeviceTestBtn': makeElement('button'),
    '#audioDeviceRefreshBtn': makeElement('button'),
    '#unlockDeviceNamesBtn': makeElement('button'),
    '#settingAudioDeviceDesc': makeElement('p'),
    '#settingsBtn': makeElement('button'),
  };

  let devices = initialDevices.slice();
  const deviceListeners = {};
  const sinkCallsPlayer = [];
  const sinkCallsCtx = [];
  const toasts = [];
  let blobCount = 0;

  function FakeHTMLMediaElement() {}
  if (sinkSupported) {
    FakeHTMLMediaElement.prototype.setSinkId = async () => {};
  }

  const audioPlayer = sinkSupported
    ? { setSinkId: async (id) => { sinkCallsPlayer.push(id); } }
    : {};

  const EqualizerManager = {
    audioCtx: sinkSupported
      ? { setSinkId: async (id) => { sinkCallsCtx.push(id); } }
      : null,
  };

  const sandbox = {
    console,
    Math,
    Set,
    ArrayBuffer,
    DataView,
    URL: { createObjectURL: () => `blob:test-${++blobCount}` },
    Blob: function FakeBlob(parts, opts) { this.parts = parts; this.type = opts && opts.type; },
    HTMLMediaElement: FakeHTMLMediaElement,
    document: { createElement: (t) => makeElement(t) },
    navigator: {
      mediaDevices: {
        enumerateDevices: async () => devices,
        addEventListener: (t, fn) => { (deviceListeners[t] = deviceListeners[t] || []).push(fn); },
      },
    },
    Audio: function FakeAudio(url) {
      return {
        src: url,
        volume: 1,
        setSinkId: sinkSupported ? async (id) => { sinkCallsPlayer.push('test:' + id); } : undefined,
        play: async () => {},
      };
    },
    setTimeout,
    clearTimeout,
    $: (sel) => els[sel] || null,
    Storage,
    audioPlayer,
    EqualizerManager,
    volume: 0.7,
    toast: (msg) => toasts.push(msg),
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code + '\n;globalThis.__mgr = AudioOutputManager;', ctx);

  return {
    mgr: ctx.__mgr,
    els,
    store,
    toasts,
    sinkCallsPlayer,
    sinkCallsCtx,
    setDevices: (next) => { devices = next.slice(); },
    fireDeviceChange: async () => {
      for (const fn of (deviceListeners.devicechange || [])) await fn();
    },
  };
}

(async () => {
  check('extracted AudioOutputManager evaluates cleanly', typeof makeEnv().mgr.init === 'function');

  section('Unsupported setSinkId fallback');
  {
    const env = makeEnv({ sinkSupported: false });
    env.mgr.init();
    check('isSupported is false when setSinkId is absent', env.mgr.isSupported === false);
    check('dropdown disabled when unsupported', env.els['#settingAudioDevice'].disabled === true);
    check('test and refresh buttons hidden when unsupported',
      env.els['#audioDeviceTestBtn'].style.display === 'none' &&
      env.els['#audioDeviceRefreshBtn'].style.display === 'none');
  }

  section('Initial scan & XSS-safe option rendering');
  {
    const env = makeEnv({
      sinkSupported: true,
      initialDevices: [
        { kind: 'audiooutput', deviceId: 'default', label: 'Default' },
        { kind: 'audiooutput', deviceId: 'spk-1', label: 'Realtek Speakers' },
        { kind: 'audiooutput', deviceId: 'bt-1', label: '<img src=x onerror=alert(1)> Buds' },
      ],
    });
    env.mgr.init();
    await new Promise(r => setTimeout(r, 15));

    const opts = env.els['#settingAudioDevice'].options;
    check('populated default + 2 explicit audiooutput options', opts.length === 3, `got ${opts.length}`);
    check('initial refresh does not hijack output or show headphone toast',
      env.mgr.currentDeviceId === 'default' && env.toasts.length === 0);
    const hostileOpt = opts.find(o => o.value === 'bt-1');
    check('device labels written as option textContent (not raw innerHTML)',
      hostileOpt && hostileOpt.textContent.includes('<img src=x onerror=alert(1)>') && hostileOpt.innerHTML === '');
  }

  section('Hotplug headphones & disconnect fallback');
  {
    const env = makeEnv({
      sinkSupported: true,
      initialDevices: [{ kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' }],
    });
    env.mgr.init();
    await new Promise(r => setTimeout(r, 15));

    env.setDevices([
      { kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' },
      { kind: 'audiooutput', deviceId: 'hp-99', label: 'Sony WH-1000XM5 Headphones' },
    ]);
    await env.fireDeviceChange();
    await new Promise(r => setTimeout(r, 20));

    check('newly plugged headphones auto-selected', env.mgr.currentDeviceId === 'hp-99');
    check('audioPlayer and EqualizerManager.audioCtx both receive new sinkId',
      env.sinkCallsPlayer.includes('hp-99') && env.sinkCallsCtx.includes('hp-99'));
    check('selection persisted to Storage', env.store.audioOutputDeviceId === 'hp-99');
    check('user notified about connected headphones',
      env.toasts.some(t => /Headphones connected/i.test(t)));

    // Unplug headphones
    env.setDevices([{ kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' }]);
    await env.fireDeviceChange();
    await new Promise(r => setTimeout(r, 20));

    check('disconnected active device falls back cleanly to default', env.mgr.currentDeviceId === 'default');
    check('fallback pushes empty sinkId string (default) to player and AudioContext',
      env.sinkCallsPlayer[env.sinkCallsPlayer.length - 1] === '' &&
      env.sinkCallsCtx[env.sinkCallsCtx.length - 1] === '');
  }

  section('Test chime WAV generation');
  {
    const env = makeEnv({ sinkSupported: true });
    const u1 = env.mgr._getChimeUrl();
    const u2 = env.mgr._getChimeUrl();
    check('generates and caches a chime URL', typeof u1 === 'string' && u1 === u2);
    await env.mgr.playTestSound();
    check('playTestSound runs cleanly without leaving test-playing stuck synchronously',
      env.els['#audioDeviceTestBtn'].classList.contains('audio-test-playing'));
  }

  console.log(`\n${failures === 0 ? 'ALL PASSED' : `${failures} FAILURE(S)`}`);
  process.exit(failures === 0 ? 0 : 1);
})();
