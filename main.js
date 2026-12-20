const { app, BrowserWindow, ipcMain, globalShortcut, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { TelemetryClient } = require('./src/telemetry');
const { startSimulator } = require('./src/sim');
const { labelFor, prettyCategory, buildPhraseBook, clean, groupFor, GROUP_ORDER, DANGER } = require('./src/phrases');
const { spawn } = require('child_process');
const readline = require('readline');
const { matchTranscript } = require('./src/match');
const whisper = require('./src/whisper');
const { WindowsVoice } = require('./src/voice');

if (process.env.HELM_USERDATA) app.setPath('userData', process.env.HELM_USERDATA);
// Screenshot checks must work while another window (the game) covers this one.
if (process.env.HELM_SHOT) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const DEFAULTS = {
  address: '127.0.0.1:2942',
  passphraseEnc: '',
  simulator: false,
  hotkey: 'Scrolllock',
  speak: true,
  engine: 'whisper', // 'whisper' (bundled model) or 'windows' (the recogniser built into Windows)
  strictness: 0.8,
  confidence: 0.5,
  micId: '',
  customPhrases: {},
};

const configFile = () => path.join(app.getPath('userData'), 'config.json');
let config = { ...DEFAULTS };
function loadConfig() {
  try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) }; } catch { /* first run */ }
}
function saveConfig() {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));
}
// The passphrase is never written to disk in clear text.
function storePassphrase(p) {
  config.passphraseEnc = p && safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(p).toString('base64') : '';
}
function readPassphrase() {
  if (!config.passphraseEnc) return '';
  try { return safeStorage.decryptString(Buffer.from(config.passphraseEnc, 'base64')); } catch { return ''; }
}

let win = null;
let sim = null;
let sessionPassphrase = '';
const client = new TelemetryClient();
const voice = { ready: false, error: '', busy: false };
const winVoice = new WindowsVoice();
let actions = [];
let actionsError = '';
let book = buildPhraseBook([]);
let hotkeyOk = false;
let latestFrame = null;
let frameDirty = false;
let pendingEvents = [];

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
const isLive = () => client.status.state === 'connected' || client.status.state === 'stalled';

function snapshot() {
  return {
    config: {
      address: config.address, simulator: config.simulator, hotkey: config.hotkey, speak: config.speak,
      strictness: config.strictness, engine: config.engine, confidence: config.confidence, micId: config.micId, hasPassphrase: !!(config.passphraseEnc || sessionPassphrase),
    },
    status: client.status,
    actions: actions.map((a) => ({
      ...a,
      label: labelFor(a.action_name),
      categoryLabel: prettyCategory(a.category),
      group: groupFor(a),
      danger: DANGER.has(a.action_name),
      phrases: book.byAction[a.action_name] || [],
      custom: config.customPhrases[a.action_name] || [],
    })),
    groupOrder: GROUP_ORDER,
    actionsError,
    voice: { available: !voice.error, error: voice.error, ready: voice.ready, hotkeyOk, windowsAvailable: WindowsVoice.available() },
  };
}
const pushState = () => send('state', snapshot());

function rebuildPhrases() {
  book = buildPhraseBook(actions, config.customPhrases);
  if (config.engine === 'windows' && winVoice.ready) winVoice.setPhrases(book.lookup);
}

async function refreshActions() {
  try {
    actions = await client.listActions();
    actionsError = actions.length ? '' : 'The game reported no triggerable actions. Set Game Telemetry Actions to Yes in the game options.';
  } catch (e) {
    actions = [];
    actionsError = `Could not load actions (${e.code || 'error'}: ${e.message}). Check that Game Telemetry Actions is set to Yes.`;
  }
  rebuildPhrases();
  pushState();
}

async function connect() {
  if (config.simulator) {
    if (!sim) sim = await startSimulator({ role: (process.argv.find((a) => a.startsWith('--sim=')) || '').slice(6) || 'pilot' });
    client.connect({ address: sim.address, passphrase: sim.passphrase });
  } else {
    client.connect({ address: config.address, passphrase: sessionPassphrase || readPassphrase() });
  }
}

// One call here is exactly one press of one action, always started by the player
// (a click, or one spoken command after pressing the talk key).
async function doTrigger(actionName, holdMs, source, heard) {
  const entry = { time: Date.now(), action: actionName, label: labelFor(actionName), source, heard: heard || '', holdMs: holdMs || 0 };
  try {
    const res = await client.trigger(actionName, holdMs);
    entry.status = res.status;
    entry.message = res.message;
  } catch (e) {
    entry.status = 'error';
    entry.message = `${e.code || ''} ${e.message}`.trim();
  }
  send('log', entry);
  return entry;
}

// The talk key (or mic button) was pressed. The window owns the microphone, so it
// starts or stops recording; this only says whether a recording may start.
function talkPressed() {
  let message = '';
  if (voice.error) message = voice.error;
  else if (!isLive()) message = 'Not connected to the game';
  else if (!actions.length) message = 'No controls available to speak to';
  else if (!voice.ready) message = 'Voice recognition is still starting';
  else if (voice.busy) message = 'Still working on the last command';
  if (message || config.engine !== 'windows') { send('voice', { type: 'talk', ok: !message, message }); return; }
  // Windows engine: the helper owns the microphone. A second press cancels.
  if (winVoice.listening) winVoice.cancel(); else winVoice.listen(6000);
}

// Events from the Windows recogniser. One recognised phrase, at most one action.
async function onWindowsVoice(m) {
  if (config.engine !== 'windows') return;
  switch (m.type) {
    case 'listening': case 'level': case 'timeout': case 'cancelled': case 'done':
      send('voice', m);
      break;
    case 'error':
      send('voice', { type: 'error', message: m.message });
      break;
    case 'rejected':
      send('voice', { type: 'rejected', text: '', closest: m.entry && m.confidence >= 0.3 ? m.entry.phrase : '' });
      break;
    case 'result': {
      if (!m.entry || m.confidence < config.confidence || !isLive() || voice.busy) {
        send('voice', { type: 'rejected', text: '', closest: m.entry ? m.entry.phrase : '' });
        break;
      }
      voice.busy = true;
      try {
        send('voice', { type: 'heard', text: m.entry.phrase, label: labelFor(m.entry.action) });
        const entry = await doTrigger(m.entry.action, m.entry.holdMs, 'voice', m.entry.phrase);
        send('voice', { type: 'executed', entry });
      } finally { voice.busy = false; }
      break;
    }
    default:
  }
}

// Starts the chosen engine and shuts the other one down, so only one uses memory.
async function startEngine() {
  voice.ready = false;
  voice.error = '';
  pushState();
  const engine = config.engine;
  try {
    if (engine === 'windows') {
      await whisper.unload();
      await winVoice.start();
      winVoice.setPhrases(book.lookup);
    } else {
      winVoice.stop();
      await whisper.load(app.getPath('userData'));
    }
    if (engine === config.engine) voice.ready = true;
  } catch (e) {
    if (engine === config.engine) voice.error = `Voice is unavailable: ${e.message}`;
  }
  pushState();
}

// One recording in, at most one action out.
async function handleAudio(samples) {
  if (voice.busy || config.engine !== 'whisper') return;
  voice.busy = true;
  send('voice', { type: 'thinking' });
  try {
    const text = await whisper.transcribe(samples);
    const m = matchTranscript(text, book.lookup, { minScore: config.strictness });
    if (!m.match) {
      send('voice', { type: 'rejected', text, closest: m.closest && m.score >= 0.5 ? m.closest.phrase : '' });
      return;
    }
    send('voice', { type: 'heard', text, label: labelFor(m.match.action) });
    const entry = await doTrigger(m.match.action, m.match.holdMs, 'voice', text);
    send('voice', { type: 'executed', entry });
  } catch (e) {
    send('voice', { type: 'error', message: e.message });
  } finally {
    voice.busy = false;
    send('voice', { type: 'done' });
  }
}

// Mouse buttons cannot be global shortcuts, so a small helper reports presses of the
// middle and side buttons. It runs only while a mouse button is the talk key.
const INPUT_HELPER = path.join(__dirname, 'build', 'helm-input.exe');
const MOUSE_KEYS = { Mouse3: 'm3', Mouse4: 'm4', Mouse5: 'm5' };
let mouseProc = null;
let lastMouseTalk = 0;
function stopMouse() {
  const p = mouseProc;
  mouseProc = null;
  if (p) { try { p.stdin.end(); } catch { /* gone */ } setTimeout(() => p.kill(), 300).unref(); }
}
function startMouse() {
  if (mouseProc) return;
  if (!fs.existsSync(INPUT_HELPER)) return;
  const p = spawn(INPUT_HELPER, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  mouseProc = p;
  p.on('error', () => { if (mouseProc === p) { mouseProc = null; hotkeyOk = false; pushState(); } });
  p.on('exit', () => { if (mouseProc === p) { mouseProc = null; hotkeyOk = false; pushState(); } });
  readline.createInterface({ input: p.stdout }).on('line', (line) => {
    if (mouseProc !== p) return;
    if (line === 'started') { hotkeyOk = !!MOUSE_KEYS[config.hotkey]; pushState(); return; }
    if (line !== MOUSE_KEYS[config.hotkey]) return;
    // The click that picks the button in Settings must not also start listening.
    if (Date.now() - lastMouseTalk < 250 || Date.now() < mouseQuietUntil) return;
    lastMouseTalk = Date.now();
    talkPressed();
  });
}
let mouseQuietUntil = 0;

function registerHotkey() {
  globalShortcut.unregisterAll();
  hotkeyOk = false;
  if (!config.hotkey) { stopMouse(); return; }
  if (MOUSE_KEYS[config.hotkey]) {
    mouseQuietUntil = Date.now() + 600;
    if (mouseProc) hotkeyOk = true; else startMouse();
    return;
  }
  stopMouse();
  try { hotkeyOk = globalShortcut.register(config.hotkey, talkPressed); } catch { hotkeyOk = false; }
}

function wire() {
  client.on('status', (s) => {
    if (s.state === 'disconnected' || s.state === 'auth_failed') { actions = []; latestFrame = null; }
    pushState();
  });
  client.on('connected', refreshActions);
  winVoice.on('event', onWindowsVoice);
  winVoice.on('exit', () => {
    if (config.engine !== 'windows') return;
    voice.ready = false;
    voice.error = 'Voice is unavailable: the Windows speech helper stopped';
    pushState();
  });
  client.on('frame', (frame) => {
    if (frame.events && frame.events.events && frame.events.events.length) {
      pendingEvents.push(...frame.events.events.map((e) => e.type));
    }
    latestFrame = frame;
    frameDirty = true;
  });
  // The game sends 20 frames a second; the display needs about 10.
  setInterval(() => {
    if (!frameDirty) return;
    frameDirty = false;
    send('frame', { frame: latestFrame, events: pendingEvents });
    pendingEvents = [];
  }, 100);

  ipcMain.handle('state', () => snapshot());
  ipcMain.handle('frame', () => ({ frame: latestFrame, events: [] }));
  ipcMain.handle('connect', async (_e, opts = {}) => {
    if (typeof opts.address === 'string' && opts.address.trim()) config.address = opts.address.trim();
    if (typeof opts.simulator === 'boolean') config.simulator = opts.simulator;
    if (typeof opts.passphrase === 'string' && opts.passphrase) {
      sessionPassphrase = opts.passphrase;
      storePassphrase(opts.passphrase);
    }
    saveConfig();
    await connect();
    return snapshot();
  });
  ipcMain.handle('disconnect', () => { client.disconnect(); return snapshot(); });
  ipcMain.handle('trigger', (_e, name, holdMs) => doTrigger(String(name), Number(holdMs) || 0, 'button'));
  ipcMain.handle('talk', () => talkPressed());
  ipcMain.handle('voice:audio', (_e, samples) => {
    if (!(samples instanceof Float32Array) || samples.length < 1600 || samples.length > whisper.SAMPLE_RATE * 15) return;
    if (!isLive() || !actions.length) return;
    return handleAudio(samples);
  });
  ipcMain.handle('actions:refresh', () => refreshActions());
  ipcMain.handle('config:set', (_e, patch = {}) => {
    if (typeof patch.speak === 'boolean') config.speak = patch.speak;
    if (typeof patch.strictness === 'number') config.strictness = Math.min(0.95, Math.max(0.6, patch.strictness));
    if (typeof patch.confidence === 'number') config.confidence = Math.min(0.9, Math.max(0.3, patch.confidence));
    if (typeof patch.micId === 'string') config.micId = patch.micId;
    if ((patch.engine === 'whisper' || patch.engine === 'windows') && patch.engine !== config.engine) {
      config.engine = patch.engine;
      startEngine();
    }
    if (typeof patch.hotkey === 'string') { config.hotkey = patch.hotkey; registerHotkey(); }
    saveConfig();
    return snapshot();
  });
  ipcMain.handle('phrases:set', (_e, actionName, phrases) => {
    const list = (Array.isArray(phrases) ? phrases : []).map(clean).filter(Boolean);
    if (list.length) config.customPhrases[actionName] = list; else delete config.customPhrases[actionName];
    saveConfig();
    rebuildPhrases();
    return snapshot();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1180, minHeight: 700,
    backgroundColor: '#0b0f14', title: 'Helm', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  // Only the microphone is ever granted, and only to Helm's own page.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));

  // Check hooks used by the build checks: screenshot the window, optionally after running a snippet.
  const shot = process.env.HELM_SHOT;
  if (shot) {
    win.webContents.on('console-message', (_e, level, message, line, source) => { if (level >= 2) console.log(`[page] ${message} (${path.basename(source)}:${line})`); });
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const js = process.env.HELM_SHOT_JS;
        if (js) await win.webContents.executeJavaScript(js).catch((e) => console.log('[shot-js]', e.message));
        if (process.env.HELM_DUMP) {
          fs.writeFileSync(process.env.HELM_DUMP, JSON.stringify({ status: client.status, actionsError, actions, frame: latestFrame }, null, 1));
        }
        let img = await win.webContents.capturePage();
        for (let i = 0; i < 5 && img.isEmpty(); i++) { await new Promise((r) => setTimeout(r, 400)); img = await win.webContents.capturePage(); }
        fs.writeFileSync(shot, img.toPNG());
        app.quit();
      }, Number(process.env.HELM_SHOT_DELAY) || 3500);
    });
  }
}

app.whenReady().then(async () => {
  loadConfig();
  if (process.argv.some((a) => a === '--sim' || a.startsWith('--sim='))) config.simulator = true;
  wire();
  registerHotkey();
  createWindow();
  if (process.env.HELM_ENGINE) config.engine = process.env.HELM_ENGINE === 'windows' ? 'windows' : 'whisper';
  startEngine();
  if (config.simulator || config.passphraseEnc) await connect().catch(() => {});
  // Check hook: feed a recorded command through the same path the microphone uses.
  if (process.env.HELM_VOICE_WAV) {
    setTimeout(() => {
      if (config.engine === 'windows') winVoice.listenWave(process.env.HELM_VOICE_WAV);
      else handleAudio(whisper.readWav(process.env.HELM_VOICE_WAV));
    }, 3500);
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopMouse();
  winVoice.stop();
  client.disconnect();
  if (sim) sim.stop();
});
app.on('window-all-closed', () => app.quit());
