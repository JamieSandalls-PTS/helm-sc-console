/* global helm */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const setText = (id, text) => { const e = $(id); if (e.textContent !== String(text)) e.textContent = text; };
const short = (v, prefix) => String(v || '').replace(prefix, '');
const title = (s) => String(s).toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const num = (n, d = 0) => (typeof n === 'number' && isFinite(n) ? n.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const pct = (r) => (typeof r === 'number' ? `${Math.round(Math.max(0, Math.min(1, r)) * 100)}%` : 'n/a');

let state = null;
let editing = null; // action_name whose phrases are being edited
let recordingHotkey = false;
const KEY_NAMES = { Mouse3: 'Middle mouse button', Mouse4: 'Mouse button 4 (back)', Mouse5: 'Mouse button 5 (forward)', Scrolllock: 'Scroll Lock' };
const keyName = (k) => (k ? KEY_NAMES[k] || k : 'none');

const STATUS = {
  ok: ['Done', 'ok'], rate_limited: ['Too fast', 'no'], map_inactive: ['Not available now', 'no'],
  unknown_action: ['Not allowed', 'no'], failed: ['Failed', 'no'], hold_not_allowed: ["Can't hold", 'no'],
  filtered: ['Blocked by game', 'no'], unspecified: ['Unknown', 'no'], error: ['Error', 'no'],
};

// ── sounds and speech ────────────────────────────────────────────────────
let audio = null;
function beep(freqs, dur = 0.09) {
  try {
    audio = audio || new AudioContext();
    freqs.forEach((f, i) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      const t = audio.currentTime + i * dur;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + dur);
    });
  } catch { /* no audio device */ }
}
function say(text) {
  if (!state || !state.config.speak) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.1; u.volume = 0.8;
    speechSynthesis.speak(u);
  } catch { /* no voices */ }
}

// ── connection ───────────────────────────────────────────────────────────
function renderState(s) {
  state = s;
  const st = s.status.state;
  const live = st === 'connected' || st === 'stalled';
  const pill = $('conn');
  pill.className = `pill ${live ? (st === 'stalled' ? 'wait' : 'on') : st === 'auth_failed' ? 'bad' : (st === 'connecting' || st === 'waiting') ? 'wait' : 'off'}`;
  setText('connText', {
    connected: s.config.simulator ? 'Simulator' : 'Connected', stalled: 'No new frames', connecting: 'Connecting…',
    waiting: 'Waiting for the game…', auth_failed: 'Passphrase rejected', disconnected: 'Not connected',
  }[st] || st);
  $('disconnectBtn').hidden = st === 'disconnected' || st === 'auth_failed';
  $('connectPanel').hidden = live;
  $('dash').hidden = !live;
  if (!live) {
    setText('shipName', 'No ship'); setText('shipSub', ''); setText('where', '');
    $('sitChip').hidden = true; $('lawChip').hidden = true; $('armChip').hidden = true;
    setText('connectMsg', st === 'auth_failed'
      ? 'The game rejected that passphrase. Copy it again from the game options (it changes if you click Regenerate).'
      : st === 'waiting' ? s.status.detail : '');
    if (!$('address').value) $('address').value = s.config.address;
    $('passphrase').placeholder = s.config.hasPassphrase && st !== 'auth_failed' ? 'Saved. Leave blank to reuse it' : 'Paste from the game options';
    $('connectBtn').disabled = st === 'connecting';
  }
  renderVoiceIdle();
  renderActions();
  setText('hotkeyText', keyName(s.config.hotkey));
  setText('hotkeyChip', s.voice.hotkeyOk ? keyName(s.config.hotkey) : s.config.hotkey ? `${keyName(s.config.hotkey)} (unavailable)` : 'none');
  $('hotkeyWarn').hidden = s.voice.hotkeyOk || !s.config.hotkey;
  $('speak').checked = s.config.speak;
  const windows = s.config.engine === 'windows';
  const thr = $('threshold');
  thr.min = windows ? 0.3 : 0.6; thr.max = windows ? 0.9 : 0.95;
  thr.value = windows ? s.config.confidence : s.config.strictness;
  setText('thrText', `${Math.round(thr.value * 100)}%`);
  setText('thrLabel', windows ? 'How sure Windows must be' : 'How close a match must be');
  $('engineSelect').value = s.config.engine;
  $('engineSelect').querySelector('[value=windows]').disabled = !s.voice.windowsAvailable;
  $('micRow').hidden = windows;
  setText('engineNote', windows
    ? 'Speech is recognised by the recogniser built into Windows, limited to your command phrases. It uses almost no memory or processor, but mishears more often. It listens on the Windows default microphone (Settings › System › Sound). Nothing leaves this PC.'
    : 'Speech is recognised on this PC by a bundled Whisper model: about 300 MB of memory, and under half a second of processor time per command. It does not use the graphics card. Nothing leaves this PC. The microphone is only open while recording.');
}

$('connectBtn').onclick = async () => {
  const passphrase = $('passphrase').value.trim();
  if (!passphrase && !state.config.hasPassphrase) { setText('connectMsg', 'Paste the passphrase from the game options first.'); return; }
  $('passphrase').value = '';
  renderState(await helm.connect({ address: $('address').value, passphrase, simulator: false }));
};
$('simBtn').onclick = async () => renderState(await helm.connect({ simulator: true }));
$('disconnectBtn').onclick = async () => renderState(await helm.disconnect());
$('passphrase').onkeydown = (e) => { if (e.key === 'Enter') $('connectBtn').click(); };

// ── telemetry ────────────────────────────────────────────────────────────
function bar(id, ratio, lowAt = 0.25, critAt = 0.1, text) {
  const b = $(`b${id}`);
  const has = typeof ratio === 'number' && isFinite(ratio);
  b.style.width = has ? `${Math.max(0, Math.min(1, ratio)) * 100}%` : '0';
  b.className = !has ? 'na' : ratio <= critAt ? 'crit' : ratio <= lowAt ? 'low' : '';
  setText(`t${id}`, text !== undefined ? text : pct(has ? ratio : undefined));
}
function kv(container, rows) {
  const key = JSON.stringify(rows);
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  container.replaceChildren(...rows.map(([k, v, cls]) => {
    const d = el('div');
    const b = el('b', cls || '', v);
    b.title = v;
    d.append(el('span', '', k), b);
    return d;
  }));
}
function lamps(container, rows) {
  const key = JSON.stringify(rows);
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  container.replaceChildren(...rows.map(([label, cls, tip]) => {
    const d = el('div', `lamp ${cls}`, label);
    if (tip) d.title = tip;
    return d;
  }));
}
const deploy = (v, down = 'Deployed', up = 'Retracted') => {
  const s = short(v, 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_');
  if (!v || s === 'UNSPECIFIED') return ['n/a', ''];
  return { DEPLOYED: [down, 'on'], RETRACTED: [up, ''], DEPLOYING: ['Deploying…', 'warn'], RETRACTING: ['Retracting…', 'warn'] }[s] || [title(s), ''];
};
const yes = (b) => (b ? 'Yes' : 'No');
const onOff = (b) => [b ? 'On' : 'Off', b ? 'on' : ''];
// "KLWE_LaserRepeater_S5_Turret_1002601767992" -> "KLWE Laser Repeater S5 Turret"
const tidy = (s) => String(s || '').replace(/_\d{6,}$/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
function distance(m) {
  if (typeof m !== 'number' || !isFinite(m)) return '–';
  if (m >= 1e9) return `${num(m / 1e9, 2)} Gm`;
  if (m >= 1e6) return `${num(m / 1e6, 1)} Mm`;
  if (m >= 1e3) return `${num(m / 1e3, 1)} km`;
  return `${num(m)} m`;
}

function arcPath(a0, a1, r = 46, c = 60) {
  const p = (a) => [c + r * Math.sin(a * Math.PI / 180), c - r * Math.cos(a * Math.PI / 180)];
  const [x0, y0] = p(a0); const [x1, y1] = p(a1);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}
function renderShields(sh) {
  const svg = $('shieldSvg');
  const faces = sh && sh.faces ? sh.faces : [];
  const key = faces.map((f) => Math.round(f * 20)).join(',') + (sh ? '' : 'none');
  if (svg.dataset.key === key) return;
  svg.dataset.key = key;
  // Face order from the game: Front, Back, Left, Right. Front is drawn at the top.
  const layouts = { 1: [[1, 359.9]], 2: [[-86, 86], [94, 266]], 4: [[-41, 41], [139, 221], [229, 311], [49, 131]] };
  const names = { 1: [''], 2: ['F', 'B'], 4: ['F', 'B', 'L', 'R'] };
  const lay = layouts[faces.length];
  let html = '';
  if (!lay) html = '<text x="60" y="63">No shields</text>';
  else {
    html += '<path d="M60 50 L64 68 L60 65 L56 68 Z" fill="none" stroke="var(--line2)" stroke-width="1"/>';
    faces.forEach((v, i) => {
      const col = v <= 0.1 ? 'var(--bad)' : v <= 0.35 ? 'var(--warn)' : 'var(--on)';
      html += `<path d="${arcPath(lay[i][0], lay[i][1])}" fill="none" stroke="var(--off)" stroke-width="8"/>`;
      if (v > 0.01) html += `<path d="${arcPath(lay[i][0], lay[i][1])}" fill="none" stroke="${col}" stroke-width="8" opacity="${(0.3 + 0.7 * v).toFixed(2)}"/>`;
      const mid = (lay[i][0] + lay[i][1]) / 2 * Math.PI / 180;
      if (faces.length > 1) html += `<text x="${(60 + 27 * Math.sin(mid)).toFixed(0)}" y="${(62.500 - 27 * Math.cos(mid)).toFixed(0)}">${names[faces.length][i]} ${Math.round(v * 100)}</text>`;
    });
    if (faces.length === 1) html += `<text x="60" y="84">${Math.round(faces[0] * 100)}%</text>`;
  }
  svg.innerHTML = html;
}

const POWER = [['powerplants', 'Power plants'], ['engines', 'Engines'], ['weapons', 'Weapons'], ['coolers', 'Coolers'],
  ['life_support', 'Life support'], ['gravity_generators', 'Gravity'], ['sensors', 'Sensors'],
  ['shield_generators', 'Shield gen'], ['shield_emitters', 'Shield emit']];
const ANN = [['pwr', 'PWR', 'Power'], ['wpn', 'WPN', 'Weapons'], ['thr', 'THR', 'Thrusters'], ['shld', 'SHLD', 'Shields'],
  ['cool', 'COOL', 'Cooling'], ['qdrv', 'QDRV', 'Quantum drive'], ['radr', 'RADR', 'Radar'], ['prox', 'PROX', 'Proximity'],
  ['hit', 'HIT', 'Incoming hit'], ['misl', 'MISL', 'Missile warning']];
const ANN_CLASS = { NOMINAL: 'on', OFF: '', MINOR_FLASHING: 'warn flash', MINOR_ON: 'warn', MAJOR_FLASHING: 'bad flash', MAJOR_ON: 'bad', UNSPECIFIED: 'na' };
const IFCS = [['ifcs_core', 'IFCS core'], ['ifcs_coupled', 'Coupled'], ['ifcs_cruise_mode', 'Cruise'],
  ['ifcs_speed_limiter', 'Speed limiter'], ['ifcs_g_safe', 'G-Safe'], ['ifcs_esp', 'ESP'],
  ['ifcs_stability', 'Stability'], ['ifcs_gravity_compensation', 'Gravity comp'], ['ifcs_wind_compensation', 'Wind comp'],
  ['ifcs_proximity_assist', 'Proximity'], ['ifcs_proximity_assist_landing', 'Landing assist'], ['ifcs_command_behaviour', 'Command']];
const OPTS = [['ifcs_spacebreak_enables_boost', 'Brake boost', 'Spacebrake also engages boost'], ['ifcs_g_safe_disabled_by_boost', 'Boost drops G-Safe', 'G-Safe is switched off while boosting'],
  ['advanced_hud_enabled_scm', 'Adv HUD SCM', 'Advanced HUD in SCM mode'], ['advanced_hud_enabled_nav', 'Adv HUD NAV', 'Advanced HUD in NAV mode'],
  ['advanced_hud_labels', 'HUD labels', 'Advanced HUD labels'], ['course_prediction', 'Course predict', 'Course prediction']];
const WSET = [['gimbals_locked', 'Gimbals locked'], ['staggered_fire', 'Staggered fire'], ['precision_lines', 'Precision lines'], ['magnified_ui', 'Magnified UI'],
  ['use_lag_pips', 'Lag pips'], ['use_single_pips', 'Single pips'], ['use_fading_pips', 'Fading pips'], ['fallback_convergence_distance', 'Fallback converge']];
const QT = { OFF: ['Off', ''], IDLE: ['Ready', 'on'], ALIGNING: ['Aligning', 'warn'], TRAVELING: ['Travelling', 'on'], COOLDOWN: ['Cooling down', 'warn'] };

function renderVehicle(v, weapons, turret) {
  setText('shipName', v.name || tidy(v.class_name) || 'Unknown vehicle');
  setText('shipSub', [v.manufacturer, title(short(v.type, 'VEHICLE_TYPE_'))].filter((x) => x && x !== 'Unspecified').join(' · '));
  const fl = v.flight || {};
  const ins = fl.instruments || {};
  const fs = fl.state || {};
  const boost = ins.boost;
  setText('speed', num(ins.speed));
  setText('speedSub', boost && boost.engaged ? 'BOOST' : fs.is_landed ? 'LANDED' : 'IN FLIGHT');
  setText('heading', String(Math.round(ins.heading || 0) % 360).padStart(3, '0'));
  setText('headingSub', ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((ins.heading || 0) / 45) % 8]);
  setText('altitude', typeof ins.altitude === 'number' ? num(ins.altitude) : '–');
  setText('altSub', `RADAR ${num(ins.radar_altitude)} m`);
  const vsi = ins.vertical_speed_indicator;
  setText('vs', typeof vsi === 'number' ? `${vsi > 0.05 ? '+' : ''}${num(vsi, 1)}` : '–');
  setText('vsSub', `AIR ${num(ins.atmospheric_density, 2)} kg/m³`);
  setText('gforce', ins.g_meter ? num(ins.g_meter.current, 1) : '–');
  setText('gSub', ins.g_meter ? `PEAK ${num(ins.g_meter.max, 1)}` : 'NO G-METER');
  const mm = v.master_mode;
  setText('mode', mm ? { NAVIGATION: 'NAV', SCM: 'SCM', STEALTH: 'STEALTH' }[short(mm.mode, 'VEHICLE_MASTER_MODE_')] || '–' : '–');
  setText('modeSub', mm ? (mm.spooled ? 'READY' : 'SPOOLING…') : '\u00a0');

  bar('Hydrogen', ins.hydrogen_fuel);
  bar('Quantum', ins.quantum_fuel);
  bar('Boost', boost ? boost.reserves : undefined, 0.3, boost && boost.critical ? 1 : 0.1);
  bar('BoostOut', boost ? boost.output : undefined, -1, -1, boost ? (boost.critical ? 'CRIT' : boost.engaged ? 'ON' : pct(boost.output)) : 'n/a');
  bar('Hull', v.health, 0.5, 0.25);
  bar('Shield', v.shields ? v.shields.level : undefined, 0.35, 0.1);
  renderShields(v.shields);

  const gear = deploy(fs.gear, 'Down', 'Up');
  const vtol = deploy(fs.vtol, 'On', 'Off');
  const tr = deploy(fs.transformation);
  const rows = [
    ['Landing gear', gear[0], gear[1]],
    ['VTOL', vtol[0], vtol[1]],
    ['Transform', tr[0], tr[1]],
    ['Lights', ...onOff(v.lights_enabled)],
    ['On the ground', yes(fs.is_landed), ''],
  ];
  if (v.doors) {
    const open = short(v.doors.open_state, 'DOOR_OPEN_STATE_') === 'OPENED';
    const locked = short(v.doors.lock_state, 'DOOR_LOCK_STATE_') === 'LOCKED';
    rows.push(['Doors', open ? 'Open' : 'Closed', open ? 'warn' : ''], ['Door locks', locked ? 'Locked' : 'Unlocked', locked ? '' : 'warn']);
  } else rows.push(['Doors', 'n/a', ''], ['Door locks', 'n/a', '']);
  rows.push(['Night vision', (fl.settings && fl.settings.flight_light_amplification) || (turret && turret.light_amplification) ? 'On' : 'Off',
    (fl.settings && fl.settings.flight_light_amplification) || (turret && turret.light_amplification) ? 'on' : '']);
  kv($('stateGrid'), rows);

  const q = v.quantum_travel;
  const qState = q ? short(q.state, 'QUANTUM_TRAVEL_STATE_') : '';
  const qs = QT[qState] || ['n/a', ''];
  bar('Spool', q ? q.spool_ratio : undefined, -1, -1);
  bar('Calib', q ? q.calibration_ratio : undefined, -1, -1);
  kv($('qtGrid'), [
    ['Drive', qs[0], qs[1]],
    ['Destination', q && q.destination ? q.destination.display_name || q.destination.id : 'None set', ''],
    ['Time to arrival', q && typeof q.eta_seconds === 'number' ? clock(q.eta_seconds) : '–', ''],
    ['Distance left', q ? distance(q.remaining_distance_m) : '–', ''],
  ]);

  lamps($('powerGrid'), v.power ? POWER.map(([k, l]) => [l, v.power[k] ? 'on' : '']) : [['No power data', 'na']]);
  lamps($('annGrid'), v.annunciators
    ? ANN.map(([k, l, tip]) => [l, ANN_CLASS[short(v.annunciators[k], 'ANNUNCIATOR_STATE_')] || 'na', tip])
    : [['No warning panel', 'na']]);
  const set = fl.settings;
  lamps($('ifcsGrid'), set
    ? IFCS.map(([k, l]) => [l, !set[k] || !set[k].enabled ? 'na' : set[k].active ? 'on' : '', !set[k] || !set[k].enabled ? 'Not available' : ''])
    : [['No flight settings', 'na']]);
  lamps($('optGrid'), set ? OPTS.map(([k, l, tip]) => [l, set[k] ? 'on' : '', tip]) : [['No flight options', 'na']]);

  const list = $('weaponList');
  const wkey = JSON.stringify(weapons || null);
  if (list.dataset.key !== wkey) {
    list.dataset.key = wkey;
    list.replaceChildren();
    setText('weaponPreset', weapons ? `Preset ${weapons.preset_index + 1}${weapons.preset_name ? ` · ${weapons.preset_name}` : ''}` : '');
    if (!weapons) list.append(el('div', 'empty', 'No weapon controls at this seat.'));
    else {
      for (const w of weapons.weapons || []) {
        const item = el('div', 'item');
        const name = el('span', w.contained_in_preset ? '' : 't-dim', tidy(w.name));
        name.title = `${w.name}${w.contained_in_preset ? '' : ' (not in the current preset)'}`;
        const tags = el('span', 'tags');
        tags.append(el('span', w.is_powered ? 't-on' : 't-dim', w.is_powered ? 'PWR ' : 'OFF '),
          el('span', w.ready_to_fire ? 't-on' : 't-warn', w.ready_to_fire ? 'READY' : 'SAFE'));
        item.append(name, tags);
        list.append(item);
      }
      for (const c of weapons.countermeasures || []) {
        const item = el('div', 'item');
        const kind = short(c.type, 'COUNTERMEASURE_TYPE_');
        item.append(el('span', '', kind === 'DECOY' ? 'Decoys (flares)' : kind === 'NOISE' ? 'Noise (chaff)' : 'Countermeasure'),
          el('span', c.amount ? 'tags' : 'tags t-warn', `×${c.amount}`));
        list.append(item);
      }
      if (!list.children.length) list.append(el('div', 'empty', 'No weapons fitted.'));
    }
  }
  lamps($('wsetGrid'), weapons && weapons.settings ? WSET.map(([k, l]) => [l, weapons.settings[k] ? 'on' : '']) : [['No weapon settings', 'na']]);
}

const OP_MODE = { INACTIVE: 'Idle', FLIGHT: 'Flight', COMBAT: 'Guns', TURRET: 'Turret', MISSILE: 'Missile', SCANNING: 'Scan', MINING: 'Mining',
  QUANTUM_NAVIGATION: 'Quantum', REFUEL: 'Refuel', SALVAGE: 'Salvage' };
function renderActor(a, contract, frame) {
  const s = a.state || {};
  const vit = a.vitals || {};
  const env = a.environment || {};
  const loc = s.location || {};
  setText('pilotName', s.player_name || '');
  const hier = loc.hierarchy ? loc.hierarchy.map((h) => h.display_name || h.id) : [];
  setText('where', hier.slice(-2).join(' › '));
  $('lawChip').hidden = !loc.jurisdiction;
  if (loc.jurisdiction) setText('lawChip', loc.jurisdiction.display_name || loc.jurisdiction.id);
  $('armChip').hidden = !loc.armistice_zone;
  const op = short(s.operator_mode, 'ACTOR_OPERATOR_MODE_');
  setText('opMode', s.operator_mode && op !== 'UNSPECIFIED' ? (OP_MODE[op] || title(op)).toUpperCase() : '–');
  const role = s.crew_role && !s.crew_role.endsWith('UNSPECIFIED') ? title(short(s.crew_role, 'ACTOR_CREW_ROLE_')) : '–';
  setText('opSub', role.toUpperCase());

  const gauge = (id, g, low, crit) => bar(id, g && g.max ? g.current / g.max : undefined, low, crit);
  gauge('Health', vit.health, 0.5, 0.25);
  gauge('Oxygen', vit.oxygen, 0.4, 0.2);
  gauge('Hunger', vit.hunger, 0.3, 0.15);
  gauge('Thirst', vit.thirst, 0.3, 0.15);
  kv($('pilotGrid'), [
    ['Body temp', `${num(vit.body_temperature ? vit.body_temperature.current : NaN, 1)} °C`, ''],
    ['Heart rate', `${num(vit.heart_rate)} bpm`, ''],
    ['Gravity', `${num(vit.gravity, 2)} G`, ''],
    ['Pressure', `${num(vit.pressure, 2)} atm`, ''],
    ['Intoxication', String(vit.intoxication_level || 0), vit.intoxication_level ? 'warn' : ''],
    ['Movement', title(short(s.locomotion, 'ACTOR_LOCOMOTION_STATE_')).replace('Eva', 'EVA'), ''],
    ['Crew role', role, ''],
    ['Seat', s.seat_name ? tidy(s.seat_name) : '–', ''],
    ['Balance', `${num(s.uec_balance)} aUEC`, ''],
    ['CrimeStat', String(s.crime_stat || 0), s.crime_stat ? 'bad' : ''],
  ]);

  const game = frame.game || {};
  const rows = [
    ['Location', hier.length ? hier.join(' › ') : 'Unknown', ''],
    ['Jurisdiction', loc.jurisdiction ? loc.jurisdiction.display_name || loc.jurisdiction.id : 'None', ''],
    ['Armistice zone', yes(loc.armistice_zone), loc.armistice_zone ? 'on' : ''],
    ['Outside temp', `${num(env.external_temperature, 1)} °C`, ''],
    ['Radiation', `${num(env.ambient_radiation_rate, 2)}`, env.ambient_radiation_rate > 0 ? 'warn' : ''],
    ['Breathable air', yes(env.breathable_atmosphere), env.breathable_atmosphere ? 'on' : 'warn'],
    ['Game', `${title(short(game.state, 'GAME_STATE_'))}${game.menu_open ? ' · menu open' : ''}${game.game_mode ? ` · ${game.game_mode}` : ''}`, ''],
    ['Game clock', frame.header && frame.header.game_time_unix_ms ? new Date(frame.header.game_time_unix_ms).toTimeString().slice(0, 8) : '–', ''],
  ];
  const d = game.debug;
  if (d) {
    rows.push(['Frame rate', `${num(d.fps)} fps · ${num(d.frame_time_ms, 1)} ms`, '']);
    if (d.network) rows.push(['Network', `${num(d.network.ping_ms)} ms · ${num(d.network.packet_loss_percent, 1)}% loss`, '']);
    if (d.server) rows.push(['Server', `${num(d.server.fps)} fps`, '']);
    if (d.vram) rows.push(['Video memory', `${num(d.vram.used_mb)} / ${num(d.vram.budget_mb)} MB`, '']);
    if (d.shard_name || d.shard_id) rows.push(['Shard', d.shard_name || d.shard_id, '']);
  }
  const ff = frame.force_feedback;
  if (ff) rows.push(['Stick feel', `shake ${num(ff.stick_shaker, 2)} · gunfire ${num(ff.gunfire, 2)}`, '']);
  kv($('worldGrid'), rows);

  $('contractCard').hidden = !contract;
  if (contract) {
    const key = JSON.stringify(contract);
    const c = $('contract');
    if (c.dataset.key !== key) {
      c.dataset.key = key;
      const ends = contract.ends_at_unix_ms ? ` · ends ${new Date(contract.ends_at_unix_ms).toTimeString().slice(0, 5)}` : '';
      c.replaceChildren(el('div', 'title', contract.title || 'Contract'),
        el('div', 'obj', contract.current_objective ? contract.current_objective.text : 'No active objective'),
        el('div', 'obj', `${contract.objectives_completed}/${contract.objectives_total} objectives${contract.giver_name ? ` · ${contract.giver_name}` : ''}${ends}`));
    }
  }
}

// What you are doing right now decides which panels and which button sets are shown.
const SITUATIONS = {
  pilot: { label: 'Pilot', tabs: null }, // null = every group
  gunner: { label: 'Gunner', tabs: ['Seat & doors', 'Weapons', 'Systems', 'Player', 'Emotes'] },
  crew: { label: 'Aboard', tabs: ['Seat & doors', 'Player', 'Emotes'] },
  foot: { label: 'On foot', tabs: ['Player', 'Emotes'] },
  menu: { label: 'Not in game', tabs: [] },
};
let situation = 'pilot';
function situationOf(frame) {
  const gs = short(frame.game && frame.game.state, 'GAME_STATE_');
  if (!frame.actor && !frame.vehicle) return 'menu';
  if (gs === 'FRONT_END' || gs === 'LOADING') return 'menu';
  const s = (frame.actor && frame.actor.state) || {};
  const role = short(s.crew_role, 'ACTOR_CREW_ROLE_');
  const aboard = !!(frame.vehicle && frame.vehicle.state);
  if (aboard && role === 'PILOT') return 'pilot';
  if (aboard && role === 'GUNNER') return 'gunner';
  if (aboard) return 'crew';
  return 'foot';
}

const EVENT_TEXT = { ACTOR_SPAWN: 'Spawned', ACTOR_DEAD: 'Died', ACTOR_ENTER_SEAT: 'Took a seat', ACTOR_LEAVE_SEAT: 'Left the seat', ACTOR_RESPAWN: 'Respawned', ACTOR_DOWNED: 'Downed' };
function onFrame({ frame, events }) {
  if (!frame) return;
  const v = frame.vehicle && frame.vehicle.state;
  const sit = situationOf(frame);
  if (sit !== situation) {
    situation = sit;
    tabPicked = null; // a new situation starts on its own first tab
    if (state) renderActions();
  }
  const chip = $('sitChip');
  chip.hidden = false;
  const loco = short(frame.actor && frame.actor.state && frame.actor.state.locomotion, 'ACTOR_LOCOMOTION_STATE_');
  setText('sitChip', sit === 'foot' && loco === 'EVA' ? 'EVA' : SITUATIONS[sit].label);
  $('shipArea').classList.toggle('foot', !v);
  if (v) renderVehicle(v, frame.weapons, frame.turret);
  else {
    const gs = short(frame.game && frame.game.state, 'GAME_STATE_');
    setText('shipName', gs === 'FRONT_END' ? 'Main menu' : gs === 'LOADING' ? 'Loading…' : 'No ship');
    setText('shipSub', frame.actor ? 'Ship panels appear when you board a vehicle' : 'Load into the universe to see your character');
  }
  renderActor(frame.actor || {}, frame.contract, frame);
  for (const t of events || []) addLog({ time: Date.now(), label: EVENT_TEXT[short(t, 'GAME_EVENT_TYPE_')] || t, source: 'game', status: 'event' });
}

// ── actions ──────────────────────────────────────────────────────────────
const MIC_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a4 4 0 0 0 4-4V6a4 4 0 0 0-8 0v5a4 4 0 0 0 4 4zm7-4a7 7 0 0 1-6 6.900V21h-2v-3.100A7 7 0 0 1 5 11h2a5 5 0 0 0 10 0z"/></svg>';
let tabPicked = null; // the tab the player clicked; null = first tab for the situation
const armed = new Map(); // danger buttons waiting for their second click

async function press(a, holdMs, btn) {
  if (a.danger && !armed.has(btn)) {
    btn.textContent = 'Click again to confirm';
    btn.classList.add('arm');
    armed.set(btn, setTimeout(() => { armed.delete(btn); btn.textContent = btn.dataset.label; btn.classList.remove('arm'); }, 3000));
    return;
  }
  if (armed.has(btn)) { clearTimeout(armed.get(btn)); armed.delete(btn); btn.classList.remove('arm'); }
  btn.disabled = true;
  const entry = await helm.trigger(a.action_name, holdMs);
  const [label, cls] = STATUS[entry.status] || STATUS.unspecified;
  btn.textContent = label;
  btn.classList.add(`res-${cls}`);
  setTimeout(() => { btn.textContent = btn.dataset.label; btn.classList.remove('res-ok', 'res-no'); btn.disabled = false; }, 900);
}

// Inside its own tab a button does not need to repeat the tab's name.
const TRIM = { Flight: /^Flight (?=Advanced)/, 'Flight assists': /^IFCS /, Emotes: /^Emote /, Weapons: /^Weapon /, Salvage: /^Salvage /, Power: /^Power (?=\S+ \S)/, Mining: /^Mining /, };
function tile(a, groupShown) {
  const t = el('div', `tile${a.holdable ? ' holdable' : ''}`);
  if (editing === a.action_name) {
    t.className = 'tile edit';
    const input = el('input');
    input.type = 'text';
    input.placeholder = `Phrases for ${a.label}, comma separated`;
    input.value = a.custom.join(', ');
    const save = el('button', 'ghost small', 'Save');
    const commit = async () => { editing = null; renderState(await helm.setPhrases(a.action_name, input.value.split(',').map((x) => x.trim()).filter(Boolean))); };
    save.onclick = commit;
    input.onkeydown = (e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { editing = null; renderActions(); } };
    t.append(input, save);
    setTimeout(() => input.focus());
    return t;
  }
  const text = TRIM[groupShown] ? a.label.replace(TRIM[groupShown], '') : a.label;
  const btn = el('button', `abtn${a.danger ? ' danger' : ''}`, text);
  btn.dataset.label = text;
  btn.title = `${a.label}\n${a.action_name}`;
  btn.onclick = () => press(a, 0, btn);
  t.append(btn);
  if (a.holdable) {
    const hold = el('button', 'abtn hold', 'HOLD');
    hold.dataset.label = 'HOLD';
    hold.title = 'Press and hold for one second';
    hold.onclick = () => press(a, 1000, hold);
    t.append(hold);
  }
  const sayLine = el('div', `say${a.phrases.length ? '' : ' none'}`);
  if (a.phrases.length) {
    sayLine.innerHTML = MIC_SVG;
    sayLine.append(el('q', '', a.phrases[0]));
    if (a.phrases.length > 1) sayLine.append(el('small', '', `+${a.phrases.length - 1}`));
    sayLine.title = `Say any of:\n${a.phrases.map((p) => `“${p}”`).join('\n')}${a.holdable ? `\n“press and hold ${a.phrases[0]}” holds it` : ''}\n\nClick to add your own phrases`;
  } else {
    sayLine.textContent = a.danger ? 'No voice phrase (click to add)' : 'Click to add a phrase';
    sayLine.title = a.danger ? 'Left without a voice phrase on purpose so it cannot be triggered by a misheard word. Click to add your own.' : 'Click to add your own phrases';
  }
  sayLine.onclick = () => { editing = a.action_name; renderActions(); };
  t.append(sayLine);
  return t;
}

function renderActions() {
  const list = $('actionList');
  const tabs = $('tabs');
  const live = state.status.state === 'connected' || state.status.state === 'stalled';
  const q = $('search').value.trim().toLowerCase();
  const all = state.actions || [];
  list.replaceChildren();
  tabs.replaceChildren();
  setText('actionCount', all.length ? `${all.length}` : '');
  if (!live) return list.append(el('div', 'empty', 'Connect to load the controls the game allows.'));
  if (!all.length) return list.append(el('div', 'empty', state.actionsError || 'Loading…'));

  const byGroup = new Map();
  for (const g of state.groupOrder || []) byGroup.set(g, []);
  for (const a of all) { if (!byGroup.has(a.group)) byGroup.set(a.group, []); byGroup.get(a.group).push(a); }
  for (const [g, items] of [...byGroup]) if (!items.length) byGroup.delete(g);
  const wanted = SITUATIONS[situation].tabs;
  const relevant = [...byGroup.keys()].filter((g) => !wanted || wanted.includes(g));
  const others = [...byGroup.keys()].filter((g) => !relevant.includes(g));
  const current = q ? null : (tabPicked && (byGroup.has(tabPicked) || tabPicked === 'All') ? tabPicked : relevant[0] || 'All');

  const addTab = (name, count, more) => {
    const b = el('button', `tab${name === current ? ' sel' : ''}${more ? ' more' : ''}`, name);
    b.append(el('small', '', String(count)));
    if (more) b.title = 'Not usually usable in your current situation';
    b.onclick = () => { tabPicked = name; $('search').value = ''; editing = null; renderActions(); };
    tabs.append(b);
  };
  for (const g of relevant) addTab(g, byGroup.get(g).length, false);
  for (const g of others) addTab(g, byGroup.get(g).length, true);
  addTab('All', all.length, false);

  const section = (name, items, heading) => {
    if (heading) list.append(el('div', 'group-name', name));
    for (const a of items) list.append(tile(a, heading ? null : name));
  };
  if (q) {
    const hit = all.filter((a) => `${a.label} ${a.action_name} ${a.group} ${a.phrases.join(' ')}`.toLowerCase().includes(q));
    if (!hit.length) return list.append(el('div', 'empty', 'No control matches that.'));
    for (const [g, items] of byGroup) { const sub = items.filter((a) => hit.includes(a)); if (sub.length) section(g, sub, true); }
  } else if (current === 'All') {
    for (const [g, items] of byGroup) section(g, items, true);
  } else section(current, byGroup.get(current) || [], false);
}
$('search').oninput = () => { editing = null; renderActions(); };

// ── log ──────────────────────────────────────────────────────────────────
function addLog(e) {
  const list = $('logList');
  if (list.firstChild && list.firstChild.classList.contains('empty')) list.replaceChildren();
  const row = el('div', 'log-row');
  const t = new Date(e.time);
  const [label, cls] = e.status === 'event' ? ['Game', ''] : STATUS[e.status] || STATUS.unspecified;
  const what = el('div', 'what', e.label);
  if (e.source === 'voice') what.append(el('small', '', `  voice “${e.heard}”`));
  if (e.holdMs) what.append(el('small', '', `  held ${e.holdMs} ms`));
  if (e.message) what.title = e.message;
  row.append(el('time', '', t.toTimeString().slice(0, 8)), what, el('span', cls === 'ok' ? 't-on' : cls === 'no' ? 't-warn' : 't-dim', label));
  list.prepend(row);
  while (list.children.length > 200) list.lastChild.remove();
}

// ── voice ────────────────────────────────────────────────────────────────
// Press the talk key (or the mic), say one command, and it stops by itself when
// you stop speaking. The microphone is only open while recording.
let rec = null;
let thinking = false;
let winListening = false;
let idleTimer = null;
function voiceLine(titleText, hint, cls = '') {
  const t = $('voiceTitle');
  t.textContent = titleText;
  t.className = `voice-title ${cls}`;
  setText('voiceHint', hint);
}
function renderVoiceIdle() {
  if (rec || thinking || winListening || !state) return;
  const v = state.voice;
  const live = state.status.state === 'connected' || state.status.state === 'stalled';
  $('mic').disabled = !v.available;
  if (!v.available) return voiceLine('Voice unavailable', v.error, 'no');
  if (!v.ready) return voiceLine('Voice control', 'Starting voice recognition…');
  if (!live) return voiceLine('Voice control', 'Connect first, then press the talk key and speak.');
  if (!state.actions.length) return voiceLine('Voice control', 'No controls to speak to yet.');
  const key = state.config.hotkey && v.hotkeyOk ? `Press ${keyName(state.config.hotkey)} or click the mic` : 'Click the mic';
  voiceLine('Voice control', `${key}, then say one command.`);
}
function backToIdle(ms = 3500) {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(renderVoiceIdle, ms);
}

async function startRecording() {
  clearTimeout(idleTimer);
  try {
    const audioOpts = { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true };
    if (state.config.micId) audioOpts.deviceId = { exact: state.config.micId };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioOpts });
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    rec = { stream, ctx, proc, src, chunks: [], t0: performance.now(), speech: false, loudRun: 0, lastLoud: 0, floor: 0.004 };
    proc.onaudioprocess = (e) => onAudio(e.inputBuffer.getChannelData(0));
    src.connect(proc);
    proc.connect(ctx.destination);
    $('mic').classList.add('listening');
    voiceLine('Listening…', 'Say one command. Press again to stop.', 'ok');
    beep([660, 880]);
  } catch (e) {
    rec = null;
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    voiceLine('Microphone problem', denied
      ? 'Windows is blocking the microphone. Allow desktop apps to use it in Settings › Privacy › Microphone.'
      : `Could not open the microphone (${e.message}). Pick another one in Settings.`, 'no');
    backToIdle(8000);
  }
}

function onAudio(data) {
  if (!rec) return;
  const now = performance.now() - rec.t0;
  if (now < 240) return; // skip our own start beep
  rec.chunks.push(new Float32Array(data));
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  const rms = Math.sqrt(sum / data.length);
  $('meter').style.width = `${Math.min(100, rms * 900)}%`;
  const loud = rms > Math.max(0.012, rec.floor * 3);
  if (loud) {
    rec.loudRun += 1;
    if (rec.loudRun >= 2) rec.speech = true;
    rec.lastLoud = now;
  } else {
    rec.loudRun = 0;
    if (!rec.speech) rec.floor = rec.floor * 0.9 + rms * 0.1;
  }
  if (rec.speech && now - rec.lastLoud > 800) stopRecording(true);
  else if (!rec.speech && now > 5000) stopRecording(false, 'timeout');
  else if (now > 9000) stopRecording(true);
}

function stopRecording(submit, why) {
  const r = rec;
  if (!r) return;
  rec = null;
  r.proc.onaudioprocess = null;
  try { r.src.disconnect(); r.proc.disconnect(); } catch { /* already closed */ }
  r.stream.getTracks().forEach((t) => t.stop());
  r.ctx.close().catch(() => {});
  $('mic').classList.remove('listening');
  $('meter').style.width = '0';
  if (!submit) {
    if (why === 'timeout') voiceLine('Heard nothing', 'Check the microphone chosen in Settings. Nothing was sent.', 'no');
    else voiceLine('Cancelled', 'Nothing was sent.');
    return backToIdle();
  }
  const total = r.chunks.reduce((n, c) => n + c.length, 0);
  const samples = new Float32Array(total);
  let off = 0;
  for (const c of r.chunks) { samples.set(c, off); off += c.length; }
  thinking = true;
  $('mic').classList.add('thinking');
  voiceLine('Working it out…', '');
  helm.sendAudio(samples);
}

function onVoice(m) {
  switch (m.type) {
    case 'talk':
      if (rec) stopRecording(rec.speech);
      else if (m.ok) startRecording();
      else { voiceLine(m.message, 'Nothing was sent.', 'no'); beep([330, 220], 0.14); backToIdle(); }
      break;
    case 'listening':
      winListening = true;
      clearTimeout(idleTimer);
      $('mic').classList.add('listening');
      voiceLine('Listening…', 'Say one command. Press again to cancel.', 'ok');
      beep([660, 880]);
      break;
    case 'level':
      if (winListening) $('meter').style.width = `${Math.min(100, m.value)}%`;
      break;
    case 'timeout':
      voiceLine('Heard nothing', 'Check the Windows default microphone. Nothing was sent.', 'no');
      backToIdle();
      break;
    case 'cancelled':
      voiceLine('Cancelled', 'Nothing was sent.');
      backToIdle();
      break;
    case 'thinking':
      thinking = true;
      clearTimeout(idleTimer);
      $('mic').classList.add('thinking');
      voiceLine('Working it out…', '');
      break;
    case 'heard':
      voiceLine(`“${m.text}”`, m.label, 'ok');
      break;
    case 'executed': {
      const [label, cls] = STATUS[m.entry.status] || STATUS.unspecified;
      voiceLine(`“${m.entry.heard}”`, `${m.entry.label}: ${label}`, cls);
      if (cls === 'ok') { beep([880, 1175]); say(m.entry.label); } else { beep([330, 220], 0.14); say(label); }
      backToIdle(5000);
      break;
    }
    case 'rejected':
      voiceLine(m.text ? `“${m.text}”` : "Didn't catch that",
        m.closest ? `Not a clear match. Closest command is “${m.closest}”. Nothing was sent.` : 'That is not one of the commands. Nothing was sent.', 'no');
      beep([330, 220], 0.14);
      backToIdle(5000);
      break;
    case 'error':
      voiceLine('Voice problem', m.message, 'no');
      backToIdle(8000);
      break;
    case 'done':
      thinking = false;
      $('mic').classList.remove('thinking');
      if (winListening) {
        winListening = false;
        $('mic').classList.remove('listening');
        $('meter').style.width = '0';
      }
      break;
    default:
  }
}
$('mic').onclick = () => helm.talk();

async function fillMics() {
  const sel = $('micSelect');
  let devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  if (devices.length && !devices.some((d) => d.label)) {
    // Device names are only readable once the microphone has been opened.
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    } catch { /* names stay blank */ }
  }
  const opts = [['', 'Windows default']];
  for (const d of devices) if (d.deviceId !== 'default' && d.deviceId !== 'communications') opts.push([d.deviceId, d.label || 'Microphone']);
  sel.replaceChildren(...opts.map(([value, label]) => {
    const o = el('option', '', label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, ''));
    o.value = value;
    return o;
  }));
  sel.value = opts.some(([v]) => v === state.config.micId) ? state.config.micId : '';
}
$('micSelect').onchange = async (e) => renderState(await helm.setConfig({ micId: e.target.value }));
$('voiceCfgBtn').onclick = () => {
  $('voiceCfg').hidden = !$('voiceCfg').hidden;
  if (!$('voiceCfg').hidden) fillMics();
};
const closeCfg = () => { recordingHotkey = false; $('voiceCfg').hidden = true; if (state) renderState(state); };
$('cfgClose').onclick = closeCfg;
$('voiceCfg').onmousedown = (e) => { if (e.target === $('voiceCfg') && !recordingHotkey) closeCfg(); };
$('speak').onchange = async (e) => renderState(await helm.setConfig({ speak: e.target.checked }));
$('threshold').onchange = async (e) => renderState(await helm.setConfig(
  state.config.engine === 'windows' ? { confidence: Number(e.target.value) } : { strictness: Number(e.target.value) }));
$('engineSelect').onchange = async (e) => {
  if (rec) stopRecording(false);
  renderState(await helm.setConfig({ engine: e.target.value }));
};
$('threshold').oninput = (e) => setText('thrText', `${Math.round(e.target.value * 100)}%`);

// Talk key capture: builds an Electron accelerator from the next key press.
function accelerator(e) {
  const c = e.code;
  let key = null;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^F\d{1,2}$/.test(c)) key = c;
  else if (/^Numpad\d$/.test(c)) key = `num${c.slice(6)}`;
  else key = { ScrollLock: 'Scrolllock', Space: 'Space', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
    Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\' }[c] || null;
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}
$('hotkeyBtn').onclick = () => {
  recordingHotkey = true;
  setText('hotkeyText', 'press a key or mouse button… (Esc cancels)');
};
// Mouse buttons as the talk key: middle, back and forward. Left and right are left alone.
const MOUSE_BUTTONS = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' };
window.addEventListener('mousedown', async (e) => {
  if (!recordingHotkey || !MOUSE_BUTTONS[e.button]) return;
  e.preventDefault();
  e.stopPropagation();
  recordingHotkey = false;
  renderState(await helm.setConfig({ hotkey: MOUSE_BUTTONS[e.button] }));
}, true);
window.addEventListener('auxclick', (e) => e.preventDefault(), true);
window.addEventListener('keydown', async (e) => {
  if (!recordingHotkey) return;
  e.preventDefault();
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  recordingHotkey = false;
  if (e.key === 'Escape') return renderState(state);
  const acc = accelerator(e);
  if (!acc) return renderState(state);
  renderState(await helm.setConfig({ hotkey: acc }));
}, true);

// ── start ────────────────────────────────────────────────────────────────
helm.on('state', renderState);
helm.on('frame', onFrame);
helm.on('voice', onVoice);
helm.on('log', addLog);
(async () => {
  renderState(await helm.state());
  onFrame(await helm.frame());
})();
