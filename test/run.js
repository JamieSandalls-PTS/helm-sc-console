// End-to-end checks against the simulator: every test asserts what came back
// over the wire (frames, statuses), not that a function was called.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { TelemetryClient } = require('../src/telemetry');
const { startSimulator } = require('../src/sim');
const { buildPhraseBook, labelFor } = require('../src/phrases');
const { matchTranscript } = require('../src/match');
const whisper = require('../src/whisper');
const { WindowsVoice, spokenForm } = require('../src/voice');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const gearOf = (f) => f.vehicle.state.flight.state.gear.replace('VEHICLE_COMPONENT_DEPLOYMENT_STATE_', '');

function nextFrame(client, pred, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { client.off('frame', on); reject(new Error('no matching frame in time')); }, timeoutMs);
    const on = (f) => { if (pred(f)) { clearTimeout(t); client.off('frame', on); resolve(f); } };
    client.on('frame', on);
  });
}
function nextStatus(client, state, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (client.status.state === state) return resolve(client.status);
    const t = setTimeout(() => reject(new Error(`status never became ${state} (is ${client.status.state})`)), timeoutMs);
    const on = (s) => { if (s.state === state) { clearTimeout(t); client.off('status', on); resolve(s); } };
    client.on('status', on);
  });
}
// Synthesises every clip in one PowerShell run. Sets clip.file.
function synthAll(clips, dir) {
  const d = dir.replace(/\\/g, '/');
  const lines = clips.map((c, i) => {
    c.file = path.join(dir, `c${i}.wav`);
    return `$s.SelectVoice('${c.voice}'); $s.SetOutputToWaveFile('${d}/c${i}.wav'); $s.Speak('${c.text.replace(/'/g, "''")}')`;
  });
  const script = path.join(dir, 'synth.ps1');
  fs.writeFileSync(script, `Add-Type -AssemblyName System.Speech\n$s = New-Object System.Speech.Synthesis.SpeechSynthesizer\n${lines.join('\n')}\n$s.Dispose()\n`);
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script]);
}

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); console.log(`PASS  ${name}`); }
  catch (e) { results.push([false, name]); console.log(`FAIL  ${name}\n      ${e.message}`); }
}

(async () => {
  const sim = await startSimulator({ passphrase: 'test-pass' });
  const client = new TelemetryClient();
  let actions = [];

  await test('streams ship telemetry with the right passphrase', async () => {
    client.connect({ address: sim.address, passphrase: 'test-pass' });
    const f = await nextFrame(client, () => true);
    assert.strictEqual(f.vehicle.state.name, 'Simulated Ship');
    assert.strictEqual(gearOf(f), 'DEPLOYED');
    assert.strictEqual(f.game.state, 'GAME_STATE_IN_GAME');
    const g = await nextFrame(client, (x) => x.header.sequence > f.header.sequence);
    assert.ok(g.header.sequence > f.header.sequence);
    assert.strictEqual(client.status.state, 'connected');
  });

  await test('lists the actions the game allows, with holdable flags', async () => {
    actions = await client.listActions();
    const ping = actions.find((a) => a.action_name === 'v_invoke_ping');
    const gear = actions.find((a) => a.action_name === 'v_deploy_landing_system');
    assert.ok(ping && ping.holdable === true);
    assert.ok(gear && gear.holdable === false && gear.category === 'spaceship_movement');
  });

  await test('a triggered action changes the ship state in the stream', async () => {
    const r = await client.trigger('v_retract_landing_system');
    assert.strictEqual(r.status, 'ok');
    const f = await nextFrame(client, (x) => gearOf(x) === 'RETRACTED');
    assert.strictEqual(f.vehicle.state.flight.state.is_landed, false);
  });

  await test('reports rate limit, bad hold and unknown action statuses', async () => {
    assert.strictEqual((await client.trigger('v_lights')).status, 'ok');
    assert.strictEqual((await client.trigger('v_lights')).status, 'rate_limited');
    assert.strictEqual((await client.trigger('v_vtol_toggle', 500)).status, 'hold_not_allowed');
    assert.strictEqual((await client.trigger('v_fire_everything')).status, 'unknown_action');
    const f = await nextFrame(client, (x) => x.vehicle.state.lights_enabled === true);
    assert.strictEqual(f.vehicle.state.lights_enabled, true);
  });

  await test('hold_ms reaches the game for holdable actions', async () => {
    assert.strictEqual((await client.trigger('v_invoke_ping', 800)).status, 'ok');
    assert.deepStrictEqual(sim.triggers[sim.triggers.length - 1], { action: 'v_invoke_ping', holdMs: 800 });
  });

  await test('a wrong passphrase is refused and not retried', async () => {
    const bad = new TelemetryClient();
    bad.connect({ address: sim.address, passphrase: 'nope' });
    const s = await nextStatus(bad, 'auth_failed');
    assert.strictEqual(s.state, 'auth_failed');
    await assert.rejects(bad.listActions(), (e) => e.code === 'UNAUTHENTICATED');
    bad.disconnect();
  });

  await test('waits and reconnects when the game is not running yet', async () => {
    const late = new TelemetryClient();
    const probe = await startSimulator({ passphrase: 'p' });
    const { port } = probe;
    probe.stop();
    await wait(200);
    late.connect({ address: `127.0.0.1:${port}`, passphrase: 'p' });
    await nextStatus(late, 'waiting', 8000);
    const again = await startSimulator({ port, passphrase: 'p' });
    await nextStatus(late, 'connected', 10000);
    late.disconnect();
    again.stop();
  });

  const book = buildPhraseBook(actions, { v_lights: ['illuminate'] });
  await test('phrase book maps spoken phrases to listed actions only', async () => {
    assert.strictEqual(book.lookup['gear down'].action, 'v_deploy_landing_system');
    assert.strictEqual(book.lookup['illuminate'].action, 'v_lights');
    assert.strictEqual(book.lookup['toggle cruise control'].action, 'v_ifcs_toggle_cruise_control');
    assert.strictEqual(book.lookup['press and hold ping'].holdMs, 1000);
    assert.strictEqual(book.lookup['press and hold gear down'], undefined);
    assert.strictEqual(labelFor('v_ifcs_reset_gmeter_max'), 'IFCS Reset G-Meter Max');
    const none = buildPhraseBook([{ action_name: 'v_lights', category: '', holdable: false }]);
    assert.strictEqual(none.lookup['gear down'], undefined);
  });

  // Voice: real audio (synthesised speech) through the real speech model and matcher,
  // ending in a real trigger whose effect is read back from the telemetry stream.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-test-'));
  const VOICES = ['Microsoft Hazel Desktop', 'Microsoft Zira Desktop'];
  const chatter = ['can you hear me', 'hang on a second', 'what was that', 'I will be right back', 'enemy on the left side',
    'go go go', 'where are we landing', 'thanks mate', 'open the pod bay doors', 'yes', 'no way', 'mode', 'toggle',
    'landing', 'lights camera action', 'pink', 'gear'];
  const clips = [];
  for (const v of VOICES) {
    for (const p of book.list) clips.push({ voice: v, text: p, want: book.lookup[p.toLowerCase()] });
    for (const p of chatter) clips.push({ voice: v, text: p, want: null });
  }
  synthAll(clips, tmp);

  await test('speech model loads from the bundled files, with downloads switched off', async () => {
    assert.strictEqual(await whisper.load(), true);
  });

  await test('spoken "gear down" lowers the gear in the telemetry stream', async () => {
    assert.strictEqual(gearOf(await nextFrame(client, () => true)), 'RETRACTED');
    const clip = clips.find((c) => c.text === 'gear down');
    const text = await whisper.transcribe(whisper.readWav(clip.file));
    console.log(`      heard "${text}"`);
    const m = matchTranscript(text, book.lookup);
    assert.ok(m.match, 'the transcript did not match a command');
    assert.strictEqual(m.match.action, 'v_deploy_landing_system');
    assert.strictEqual((await client.trigger(m.match.action, m.match.holdMs)).status, 'ok');
    await nextFrame(client, (x) => gearOf(x) === 'DEPLOYED');
  });

  await test('spoken "press and hold ping" sends a held press', async () => {
    const clip = clips.find((c) => c.text === 'press and hold ping');
    const m = matchTranscript(await whisper.transcribe(whisper.readWav(clip.file)), book.lookup);
    assert.ok(m.match && m.match.action === 'v_invoke_ping' && m.match.holdMs === 1000);
    await wait(250);
    assert.strictEqual((await client.trigger(m.match.action, m.match.holdMs)).status, 'ok');
    assert.deepStrictEqual(sim.triggers[sim.triggers.length - 1], { action: 'v_invoke_ping', holdMs: 1000 });
  });

  const heard = [];
  await test('every command phrase, in two voices: none maps to a wrong action, at least 90% are understood', async () => {
    for (const c of clips.filter((x) => x.want)) {
      const text = await whisper.transcribe(whisper.readWav(c.file));
      heard.push({ ...c, text2: text, m: matchTranscript(text, book.lookup) });
    }
    const same = (h) => h.m.match && h.m.match.action === h.want.action && h.m.match.holdMs === h.want.holdMs;
    const wrong = heard.filter((h) => h.m.match && !same(h));
    const missed = heard.filter((h) => !h.m.match);
    const right = heard.filter(same);
    console.log(`      ${right.length}/${heard.length} understood, ${missed.length} not matched, ${wrong.length} wrong`);
    for (const h of missed) console.log(`      not matched: "${h.text}" heard as "${h.text2}"`);
    for (const h of wrong) console.log(`      WRONG: "${h.text}" heard as "${h.text2}" -> ${h.m.match.action}`);
    assert.strictEqual(wrong.length, 0);
    assert.ok(right.length / heard.length >= 0.9, `only ${right.length}/${heard.length} understood`);
  });

  await test('speech that is not a command never triggers anything', async () => {
    const accepted = [];
    for (const c of clips.filter((x) => !x.want)) {
      const text = await whisper.transcribe(whisper.readWav(c.file));
      const m = matchTranscript(text, book.lookup);
      if (m.match) accepted.push(`"${c.text}" heard as "${text}" -> ${m.match.phrase}`);
    }
    for (const a of accepted) console.log(`      accepted: ${a}`);
    assert.strictEqual(accepted.length, 0);
  });

  // The Windows engine: the same clips through the recogniser built into Windows.
  const win = new WindowsVoice();
  const recognise = (file) => new Promise((resolve, reject) => {
    let got = null;
    const t = setTimeout(() => { win.off('event', on); reject(new Error('the Windows recogniser did not answer')); }, 20000);
    const on = (m) => {
      if (['result', 'rejected', 'timeout', 'error'].includes(m.type)) got = m;
      if (m.type === 'done') { clearTimeout(t); win.off('event', on); resolve(got || { type: 'timeout' }); }
    };
    win.on('event', on);
    win.listenWave(file);
  });

  await test('Windows engine: abbreviations are given to Windows the way they are said', async () => {
    assert.strictEqual(spokenForm('toggle vtol'), 'toggle vee tol');
    assert.strictEqual(spokenForm('SCM mode'), 'S C M mode');
    assert.strictEqual(spokenForm('gear down'), 'gear down');
  });

  await test('Windows engine: spoken "gear up" raises the gear in the telemetry stream', async () => {
    await win.start();
    const ready = new Promise((r) => win.on('event', function on(m) { if (m.type === 'ready') { win.off('event', on); r(m); } }));
    win.setPhrases(book.lookup);
    assert.ok((await ready).phrases >= actions.length);
    assert.strictEqual(gearOf(await nextFrame(client, () => true)), 'DEPLOYED');
    const m = await recognise(clips.find((c) => c.text === 'gear up' && c.voice === VOICES[1]).file);
    console.log(`      ${m.type} "${m.text}" confidence ${m.confidence}`);
    assert.strictEqual(m.type, 'result');
    assert.ok(m.confidence >= 0.5, 'below the default confidence, so the app would not send it');
    assert.strictEqual(m.entry.action, 'v_retract_landing_system');
    await wait(250);
    assert.strictEqual((await client.trigger(m.entry.action, m.entry.holdMs)).status, 'ok');
    await nextFrame(client, (x) => gearOf(x) === 'RETRACTED');
  });

  await test('Windows engine: silence ends in a timeout and no result', async () => {
    const silent = path.join(tmp, 'silence.wav');
    const n = 16000 * 2;
    const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    fs.writeFileSync(silent, b);
    assert.strictEqual((await recognise(silent)).type, 'timeout');
  });

  // Measurement, not a pass/fail check: how the Windows engine does on the same clips.
  {
    const rows = [];
    for (const c of clips) rows.push({ c, m: await recognise(c.file) });
    const cmds = clips.filter((c) => c.want).length;
    for (const min of [0.3, 0.4, 0.5]) {
      let right = 0; let wrong = 0; let falseAccept = 0;
      for (const { c, m } of rows) {
        if (!(m.type === 'result' && m.confidence >= min && m.entry)) continue;
        if (!c.want) falseAccept += 1;
        else if (m.entry.action === c.want.action && m.entry.holdMs === c.want.holdMs) right += 1;
        else wrong += 1;
      }
      console.log(`INFO  Windows engine, confidence ${min}: ${right}/${cmds} understood, ${cmds - right - wrong} not matched, ${wrong} wrong action; ${falseAccept}/${clips.length - cmds} chatter clips wrongly accepted`);
    }
  }
  win.stop();

  client.disconnect();
  sim.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter(([ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
})();
