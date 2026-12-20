// Turns the action ids the game reports (e.g. "v_toggle_landing_system") into
// readable labels and spoken phrases. The action list itself is never hardcoded:
// it always comes from ListTriggerableActions. Only the nicknames below are ours,
// and they apply only when the game actually lists that action.

const PREFIXES = new Set(['v', 'pc', 'pl', 'ui']);
// Filler words in the game's ids that add nothing when read or spoken.
const FILLER = new Set(['set', 'state']);

// Actions that are costly to trigger by accident. They get no spoken phrase unless you
// add one yourself, and their button asks for a second click.
const DANGER = new Set(['v_self_destruct', 'v_eject', 'v_emergency_exit', 'v_jettison_volatile_cargo']);

// The game's categories, gathered into the tabs Helm shows.
const GROUPS = {
  spaceship_movement: 'Flight', spaceship_power: 'Power', seat_general: 'Seat & doors',
  lights_controller: 'Systems', spaceship_quantum: 'Systems', spaceship_radar: 'Systems', spaceship_scanning: 'Systems',
  spaceship_docking: 'Systems', spaceship_general: 'Systems', spaceship_target_hailing: 'Systems',
  spaceship_weapons: 'Weapons', spaceship_mining: 'Mining', spaceship_salvage: 'Salvage',
  player: 'Player', player_choice: 'Player', player_input_optical_tracking: 'Player', player_emotes: 'Emotes',
};
const GROUP_ORDER = ['Flight', 'Flight assists', 'Power', 'Systems', 'Seat & doors', 'Weapons', 'Mining', 'Salvage', 'Player', 'Emotes'];
function groupFor(action) {
  if (/^v_ifcs_/.test(action.action_name)) return 'Flight assists';
  return GROUPS[action.category] || prettyCategory(String(action.category || '').replace(/^spaceship_/, ''));
}

// token -> [label form, spoken form]
const WORDS = {
  ifcs: ['IFCS', ''],
  vtol: ['VTOL', 'vtol'],
  scm: ['SCM', 'SCM'],
  nav: ['NAV', 'nav'],
  esp: ['ESP', 'ESP'],
  atc: ['ATC', 'ATC'],
  hud: ['HUD', 'hud'],
  mfd: ['MFD', 'MFD'],
  qt: ['Quantum', 'quantum'],
  qdrive: ['Quantum Drive', 'quantum drive'],
  gmeter: ['G-Meter', 'G meter'],
  gforce: ['G-Force', 'G force'],
  gsafe: ['G-Safe', 'G safe'],
  doorlocks: ['Door Locks', 'door locks'],
  flightready: ['Flight Ready', 'flight ready'],
  mobiglas: ['mobiGlas', 'mobiglass'],
  max: ['Max', 'max'],
  foip: ['FOIP', 'face tracking'],
  viewownplayer: ['View Own Player', 'view own player'],
  cyclechannel: ['Cycle Channel', 'cycle channel'],
  headtrack: ['Head Tracking', 'head tracking'],
  hmd: ['Headset', 'headset'],
  starmap: ['Star Map', 'star map'],
  inc: ['Increase', 'increase'],
  dec: ['Decrease', 'decrease'],
  prec: ['Precision', 'precision'],
  pip: ['Pip', 'pip'],
  portlocks: ['Port Locks', 'port locks'],
  pit: ['Personal', 'personal'],
};

// Friendlier things to say, for action ids we know or expect. Ignored if the game
// does not list the action.
const NICKNAMES = {
  v_deploy_landing_system: ['gear down', 'landing gear down', 'deploy landing gear', 'lower landing gear'],
  v_retract_landing_system: ['gear up', 'landing gear up', 'retract landing gear', 'raise landing gear'],
  v_toggle_landing_system: ['landing gear', 'toggle landing gear'],
  v_invoke_ping: ['ping', 'send ping'],
  v_master_mode_set_scm: ['combat mode', 'SCM mode'],
  v_master_mode_set_nav: ['nav mode', 'navigation mode'],
  v_master_mode_set_stealth: ['stealth mode', 'go dark'],
  v_master_mode_cycle: ['cycle master mode', 'switch mode'],
  v_ifcs_reset_gmeter_max: ['reset G meter'],
  v_lights: ['lights', 'toggle lights', 'headlights'],
  v_flightready: ['flight ready', 'start up', 'power up'],
  v_power_toggle: ['main power', 'toggle power'],
  v_toggle_vtol: ['vtol', 'vertical thrusters'],
  v_vtol_toggle: ['vtol', 'toggle vtol'],
  v_toggle_qdrive_engagement: ['quantum drive', 'engage quantum'],
  v_atc_request: ['request landing', 'call ATC'],
  v_toggle_docking_request: ['request docking'],
  v_open_all_doors: ['open doors', 'open all doors'],
  v_close_all_doors: ['close doors', 'close all doors'],
  v_lock_all_doors: ['lock doors', 'lock all doors'],
  v_unlock_all_doors: ['unlock doors', 'unlock all doors'],
  v_scanning_trigger_scan: ['scan', 'trigger scan'],
  v_target_hail: ['hail target'],
  mobiglas: ['mobiglass'],
  v_starmap: ['star map'],
  toggle_flashlight: ['flashlight', 'torch'],
};

function tokens(actionName) {
  const parts = String(actionName).replace(/([a-z])([A-Z])/g, '$1_$2').replace(/([a-z])(\d)/gi, '$1_$2')
    .toLowerCase().split(/[_\s]+/).filter(Boolean);
  if (parts.length > 1 && PREFIXES.has(parts[0])) parts.shift();
  const kept = parts.filter((p) => !FILLER.has(p));
  return kept.length ? kept : parts;
}

function labelFor(actionName) {
  return tokens(actionName)
    .map((t) => (WORDS[t] ? WORDS[t][0] : t.charAt(0).toUpperCase() + t.slice(1)))
    .join(' ');
}

function prettyCategory(category) {
  if (!category) return 'Other';
  return category.split(/[_\s]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function clean(phrase) {
  return String(phrase).replace(/[^A-Za-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim();
}

function autoPhrases(actionName) {
  let spoken = tokens(actionName).map((t) => (WORDS[t] ? WORDS[t][1] : t)).filter(Boolean);
  if (!spoken.length) spoken = tokens(actionName);
  const out = [];
  const i = spoken.indexOf('toggle');
  if (i >= 0) {
    const rest = spoken.filter((_, j) => j !== i);
    if (rest.length) {
      out.push(['toggle', ...rest].join(' '));
      out.push(rest.join(' '));
    } else out.push('toggle');
  } else {
    out.push(spoken.join(' '));
  }
  return out;
}

// Returns { byAction: {name: [phrases]}, lookup: {lowercased phrase: {action, holdMs}}, list: [phrases] }
// custom: { action_name: [user phrases] } — user phrases win any clash.
function buildPhraseBook(actions, custom = {}, holdMs = 1000) {
  const lookup = {};
  const byAction = {};
  const claim = (phrase, action, hold) => {
    const p = clean(phrase);
    const key = p.toLowerCase();
    if (!p || lookup[key]) return false;
    lookup[key] = { action, holdMs: hold || 0, phrase: p };
    (byAction[action] = byAction[action] || []).push(p);
    return true;
  };
  for (const a of actions) byAction[a.action_name] = [];
  // Priority order: the user's own phrases, then nicknames, then generated ones.
  for (const a of actions) for (const p of custom[a.action_name] || []) claim(p, a.action_name);
  const spoken = actions.filter((a) => !DANGER.has(a.action_name));
  for (const a of spoken) for (const p of NICKNAMES[a.action_name] || []) claim(p, a.action_name);
  for (const a of spoken) for (const p of autoPhrases(a.action_name)) claim(p, a.action_name);
  // "press and hold <phrase>" holds the action, only for actions the game marks holdable.
  for (const a of actions) {
    if (!a.holdable) continue;
    for (const p of [...byAction[a.action_name]]) {
      const key = `press and hold ${p}`.toLowerCase();
      if (!lookup[key]) lookup[key] = { action: a.action_name, holdMs, phrase: `press and hold ${p}` };
    }
  }
  return { byAction, lookup, list: Object.values(lookup).map((v) => v.phrase) };
}

module.exports = { DANGER, GROUP_ORDER, groupFor, labelFor, prettyCategory, buildPhraseBook, autoPhrases, clean };
