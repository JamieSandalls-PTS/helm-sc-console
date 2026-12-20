// A stand-in for the game's telemetry service, so Helm can be tried and tested
// without Star Citizen running. It speaks the same proto, checks the passphrase
// the same way, and applies the documented rules (200 ms repeat limit, hold only
// on holdable actions). The ship it flies and most of its action ids are made up;
// the real list always comes from the game.
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('./telemetry');

const DEP = 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_';
const ST = 'TRIGGER_GAME_ACTION_STATUS_';
const ANN = 'ANNUNCIATOR_STATE_';

// role: 'pilot' (default), 'gunner', 'crew' (aboard, no station) or 'foot' (no ship at all)
function startSimulator({ port = 0, passphrase = 'simulator', intervalMs = 50, role = 'pilot' } = {}) {
  const pkg = loadProto();
  const s = {
    seq: 0,
    gear: 'DEPLOYED', vtol: 'RETRACTED', landed: true,
    lights: false, doorsOpen: false, doorsLocked: true,
    power: { powerplants: true, engines: true, weapons: true, coolers: true, life_support: true,
      gravity_generators: true, sensors: true, shield_generators: true, shield_emitters: true },
    mode: 'VEHICLE_MASTER_MODE_SCM', spooled: true,
    coupled: true, cruise: false, gsafe: true, limiter: true,
    speed: 0, heading: 214, altitude: 1240, vsi: 0, g: 1, gMax: 1,
    hydrogen: 0.82, quantum: 0.64, boost: 1, shields: [1, 1, 1, 1], health: 0.97,
    pings: 0, lastHoldMs: 0,
    qt: 'QUANTUM_TRAVEL_STATE_IDLE',
  };
  const triggers = []; // every accepted trigger: { action, holdMs }
  const lastAt = {};

  const move = (key, target) => {
    s[key] = target === 'DEPLOYED' ? 'DEPLOYING' : 'RETRACTING';
    setTimeout(() => { s[key] = target; }, 1200);
  };
  const setMode = (mode) => {
    s.mode = mode; s.spooled = false;
    setTimeout(() => { s.spooled = true; }, 1500);
  };
  const togglePower = (k) => () => { s.power[k] = !s.power[k]; };

  // [action_name, category, holdable, effect]
  const actions = [
    ['v_deploy_landing_system', 'spaceship_movement', false, () => move('gear', 'DEPLOYED')],
    ['v_retract_landing_system', 'spaceship_movement', false, () => { move('gear', 'RETRACTED'); s.landed = false; }],
    ['v_toggle_landing_system', 'spaceship_movement', false, () => {
      const up = s.gear === 'RETRACTED' || s.gear === 'RETRACTING';
      move('gear', up ? 'DEPLOYED' : 'RETRACTED');
      if (!up) s.landed = false;
    }],
    ['v_vtol_toggle', 'spaceship_movement', false, () => move('vtol', s.vtol === 'DEPLOYED' ? 'RETRACTED' : 'DEPLOYED')],
    ['v_ifcs_vector_decoupling_toggle', 'spaceship_movement', false, () => { s.coupled = !s.coupled; }],
    ['v_ifcs_toggle_cruise_control', 'spaceship_movement', false, () => { s.cruise = !s.cruise; }],
    ['v_ifcs_toggle_gforce_safety', 'spaceship_movement', false, () => { s.gsafe = !s.gsafe; }],
    ['v_ifcs_speed_limiter_toggle', 'spaceship_movement', false, () => { s.limiter = !s.limiter; }],
    ['v_ifcs_reset_gmeter_max', 'spaceship_movement', false, () => { s.gMax = s.g; }],
    ['v_master_mode_set_scm', 'spaceship_movement', false, () => setMode('VEHICLE_MASTER_MODE_SCM')],
    ['v_master_mode_set_nav', 'spaceship_movement', false, () => setMode('VEHICLE_MASTER_MODE_NAVIGATION')],
    ['v_master_mode_set_stealth', 'spaceship_movement', false, () => setMode('VEHICLE_MASTER_MODE_STEALTH')],
    ['v_invoke_ping', 'spaceship_radar', true, () => { s.pings += 1; }],
    ['v_power_toggle', 'spaceship_power', false, () => {
      const on = !s.power.powerplants;
      for (const k of Object.keys(s.power)) s.power[k] = on;
    }],
    ['v_power_toggle_thrusters', 'spaceship_power', false, togglePower('engines')],
    ['v_power_toggle_shields', 'spaceship_power', false, () => {
      s.power.shield_generators = !s.power.shield_generators;
      s.power.shield_emitters = s.power.shield_generators;
    }],
    ['v_power_toggle_weapons', 'spaceship_power', false, togglePower('weapons')],
    ['v_lights', 'lights_controller', false, () => { s.lights = !s.lights; }],
    ['v_toggle_all_doors', 'seat_general', false, () => { s.doorsOpen = !s.doorsOpen; }],
    ['v_toggle_all_doorlocks', 'seat_general', false, () => { s.doorsLocked = !s.doorsLocked; }],
    ['mobiglas', 'player', false, () => {}],
    ['emote_salute', 'player_emotes', false, () => {}],
  ];
  const byName = new Map(actions.map((a) => [a[0], a]));

  const authed = (call) => {
    const h = call.metadata.get('authorization')[0];
    return !passphrase || h === `Bearer ${passphrase}`;
  };
  const denied = { code: grpc.status.UNAUTHENTICATED, details: 'Missing or wrong passphrase' };

  const frame = () => {
    s.seq += 1;
    const t = Date.now() / 1000;
    const flying = !s.landed && s.power.engines;
    const target = flying ? (s.mode.endsWith('NAVIGATION') ? 980 : 210) + 25 * Math.sin(t / 3) : 0;
    s.speed += (target - s.speed) * 0.02;
    if (flying) {
      s.heading = (s.heading + 0.08) % 360;
      s.vsi = 6 * Math.sin(t / 5);
      s.altitude += s.vsi * 0.05;
      s.g = 1 + 0.6 * Math.abs(Math.sin(t / 2));
      s.hydrogen = Math.max(0, s.hydrogen - 0.000004);
    } else { s.vsi = 0; s.g = 1; }
    s.gMax = Math.max(s.gMax, s.g);
    const shieldsOn = s.power.shield_generators;
    s.shields = s.shields.map((v) => Math.max(0, Math.min(1, v + (shieldsOn ? 0.01 : -0.02))));
    const avail = (active) => ({ enabled: true, active });
    const lamp = (on) => ANN + (on ? 'NOMINAL' : 'OFF');
    const out = {
      header: { sequence: s.seq, game_time_unix_ms: Date.now() },
      game: { state: 'GAME_STATE_IN_GAME', menu_open: false, game_mode: 'SC_Default' },
      actor: {
        vitals: {
          health: { current: 100, max: 100 }, oxygen: { current: 98, max: 100 },
          hunger: { current: 71, max: 100 }, thirst: { current: 64, max: 100 },
          body_temperature: { current: 36.8, max: 42 }, heart_rate: 72 + 4 * Math.sin(t / 4),
          gravity: 1, pressure: 1, intoxication_level: 0,
        },
        state: {
          locomotion: 'ACTOR_LOCOMOTION_STATE_SEATED', crew_role: 'ACTOR_CREW_ROLE_PILOT',
          seat_name: 'Pilot', uec_balance: 184250, operator_mode: 'ACTOR_OPERATOR_MODE_FLIGHT',
          location: {
            hierarchy: [
              { id: 'sim_system', display_name: 'Simulator System' },
              { id: 'sim_planet', display_name: 'Test Planet' },
              { id: 'sim_pad', display_name: 'Landing Pad 04' },
            ],
            jurisdiction: { id: 'sim_law', display_name: 'Simulated Space' },
            armistice_zone: s.landed,
          },
          crime_stat: 0, player_name: 'SimPilot',
        },
        environment: { external_temperature: 18, ambient_radiation_rate: 0, breathable_atmosphere: true },
      },
      vehicle: {
        state: {
          name: 'Simulated Ship', class_name: 'SIM_Trainer', manufacturer: 'Helm Simulator',
          type: 'VEHICLE_TYPE_SPACESHIP', lights_enabled: s.lights,
          doors: {
            open_state: s.doorsOpen ? 'DOOR_OPEN_STATE_OPENED' : 'DOOR_OPEN_STATE_CLOSED',
            lock_state: s.doorsLocked ? 'DOOR_LOCK_STATE_LOCKED' : 'DOOR_LOCK_STATE_UNLOCKED',
          },
          annunciators: {
            pwr: lamp(s.power.powerplants), wpn: lamp(s.power.weapons), thr: lamp(s.power.engines),
            shld: s.power.shield_generators ? ANN + 'NOMINAL' : ANN + 'MINOR_ON',
            cool: lamp(s.power.coolers), qdrv: ANN + 'NOMINAL', radr: lamp(s.power.sensors),
            prox: ANN + 'NOMINAL', hit: ANN + 'NOMINAL', misl: ANN + 'NOMINAL',
          },
          flight: {
            state: { is_landed: s.landed, gear: DEP + s.gear, vtol: DEP + s.vtol },
            settings: {
              ifcs_coupled: avail(s.coupled), ifcs_esp: avail(true), ifcs_gravity_compensation: avail(true),
              ifcs_g_safe: avail(s.gsafe), ifcs_cruise_mode: avail(s.cruise), ifcs_speed_limiter: avail(s.limiter),
              ifcs_proximity_assist: avail(true), ifcs_proximity_assist_landing: avail(true),
              ifcs_stability: avail(true), ifcs_core: avail(s.power.powerplants),
              ifcs_wind_compensation: avail(true), ifcs_command_behaviour: { enabled: false, active: false },
            },
            instruments: {
              speed: s.speed, hydrogen_fuel: s.hydrogen, quantum_fuel: s.quantum,
              g_meter: { current: s.g, max: s.gMax },
              boost: { engaged: false, output: 0, reserves: s.boost, critical: false },
              altitude: s.altitude, radar_altitude: s.landed ? 0 : 310 + s.altitude - 1240,
              vertical_speed_indicator: s.vsi, atmospheric_density: 1.1, heading: s.heading,
            },
          },
          power: s.power,
          shields: { level: s.shields.reduce((a, b) => a + b, 0) / 4, faces: s.shields },
          health: s.health,
          master_mode: { mode: s.mode, spooled: s.spooled },
          quantum_travel: { state: s.qt, spool_ratio: 0, calibration_ratio: 0 },
        },
      },
      weapons: {
        settings: { gimbals_locked: false, staggered_fire: false },
        preset_index: 0, preset_name: 'All Weapons',
        weapons: [
          { name: 'Training Laser Repeater', is_powered: s.power.weapons, ready_to_fire: s.power.weapons && !s.landed, contained_in_preset: true },
          { name: 'Training Laser Repeater', is_powered: s.power.weapons, ready_to_fire: s.power.weapons && !s.landed, contained_in_preset: true },
        ],
        countermeasures: [
          { type: 'COUNTERMEASURE_TYPE_DECOY', amount: 24 },
          { type: 'COUNTERMEASURE_TYPE_NOISE', amount: 12 },
        ],
      },
    };
    const st = out.actor.state;
    if (role === 'gunner') {
      st.crew_role = 'ACTOR_CREW_ROLE_GUNNER'; st.seat_name = 'SIM_Trainer_Turret_Top_1002601767985';
      st.operator_mode = 'ACTOR_OPERATOR_MODE_TURRET';
      out.turret = { light_amplification: false };
    } else if (role === 'crew') {
      st.crew_role = 'ACTOR_CREW_ROLE_CREW'; st.locomotion = 'ACTOR_LOCOMOTION_STATE_ON_FOOT';
      st.seat_name = ''; st.operator_mode = 'ACTOR_OPERATOR_MODE_INACTIVE';
      delete out.weapons;
    } else if (role === 'foot') {
      st.crew_role = 'ACTOR_CREW_ROLE_UNSPECIFIED'; st.locomotion = 'ACTOR_LOCOMOTION_STATE_ON_FOOT';
      st.seat_name = ''; st.operator_mode = 'ACTOR_OPERATOR_MODE_INACTIVE';
      st.location.hierarchy[2] = { id: 'sim_station', display_name: 'Test Station' };
      st.location.armistice_zone = true;
      delete out.vehicle; delete out.weapons;
    }
    return out;
  };

  const impl = {
    TelemetryStream(call) {
      if (!authed(call)) return call.emit('error', denied);
      const timer = setInterval(() => call.write(frame()), intervalMs);
      const stop = () => clearInterval(timer);
      call.on('cancelled', stop);
      call.on('close', stop);
      call.on('error', stop);
    },
    ListTriggerableActions(call, cb) {
      if (!authed(call)) return cb(denied);
      cb(null, { actions: actions.map(([action_name, category, holdable]) => ({ action_name, category, holdable })) });
    },
    TriggerGameAction(call, cb) {
      if (!authed(call)) return cb(denied);
      const { action_name: name, hold_ms: holdMs } = call.request;
      const a = byName.get(name);
      if (!a) return cb(null, { status: ST + 'UNKNOWN_ACTION', message: `${name} is not triggerable` });
      if (holdMs && !a[2]) return cb(null, { status: ST + 'HOLD_NOT_ALLOWED', message: '' });
      const now = Date.now();
      if (lastAt[name] && now - lastAt[name] < 200) return cb(null, { status: ST + 'RATE_LIMITED', message: '' });
      lastAt[name] = now;
      s.lastHoldMs = holdMs || 0;
      triggers.push({ action: name, holdMs: holdMs || 0 });
      a[3]();
      cb(null, { status: ST + 'OK', message: '' });
    },
  };

  const server = new grpc.Server();
  server.addService(pkg.GameTelemetryService.service, impl);
  return new Promise((resolve, reject) => {
    server.bindAsync(`127.0.0.1:${port}`, grpc.ServerCredentials.createInsecure(), (err, bound) => {
      if (err) return reject(err);
      resolve({
        port: bound, address: `127.0.0.1:${bound}`, passphrase, state: s, triggers,
        stop: () => server.forceShutdown(),
      });
    });
  });
}

module.exports = { startSimulator };
