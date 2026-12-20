// Client for the game's GameTelemetryService (gRPC, 127.0.0.1:2942 by default).
// No Electron dependencies, so tests can drive it directly.
const path = require('path');
const { EventEmitter } = require('events');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const PROTO_ROOT = path.join(__dirname, '..', 'proto');

let cachedPkg = null;
function loadProto() {
  if (!cachedPkg) {
    const def = protoLoader.loadSync('sc/game/telemetry/v1/api.proto', {
      includeDirs: [PROTO_ROOT],
      keepCase: true,
      longs: Number,
      enums: String,
      defaults: true, // plain fields get defaults; `optional` fields stay absent when unset
      oneofs: true,
    });
    cachedPkg = grpc.loadPackageDefinition(def).sc.game.telemetry.v1;
  }
  return cachedPkg;
}

const STATUS_PREFIX = 'TRIGGER_GAME_ACTION_STATUS_';
const RETRY_MS = 2000;
const STALL_MS = 3000;

class TelemetryClient extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.stream = null;
    this.meta = null;
    this.address = null;
    this.wanted = false;
    this.retryTimer = null;
    this.stallTimer = null;
    this.status = { state: 'disconnected', detail: '' };
    this.lastSequence = null;
    this.contract = null; // last ContractDetails received, kept across frames per the docs
    this.contractRevision = null;
  }

  setStatus(state, detail = '') {
    if (this.status.state === state && this.status.detail === detail) return;
    this.status = { state, detail, address: this.address };
    this.emit('status', this.status);
  }

  connect({ address, passphrase }) {
    this.disconnect();
    this.address = address;
    this.wanted = true;
    const { GameTelemetryService } = loadProto();
    this.client = new GameTelemetryService(address, grpc.credentials.createInsecure());
    this.meta = new grpc.Metadata();
    // "Bearer " is case-sensitive.
    if (passphrase) this.meta.set('authorization', `Bearer ${passphrase}`);
    this.openStream();
  }

  disconnect() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.stallTimer);
    if (this.stream) {
      this.stream.removeAllListeners();
      this.stream.on('error', () => {});
      this.stream.cancel();
      this.stream = null;
    }
    if (this.client) {
      this.client.close();
      this.client = null;
    }
    this.lastSequence = null;
    this.contract = null;
    this.contractRevision = null;
    this.setStatus('disconnected');
  }

  openStream() {
    if (!this.wanted || !this.client) return;
    if (this.status.state !== 'waiting') this.setStatus('connecting');
    const stream = this.client.TelemetryStream({}, this.meta);
    this.stream = stream;
    let lastFrameAt = Date.now();
    let lastSeqChangeAt = Date.now();

    clearInterval(this.stallTimer);
    this.stallTimer = setInterval(() => {
      if (this.status.state !== 'connected' && this.status.state !== 'stalled') return;
      const frozen = Date.now() - Math.min(lastFrameAt, lastSeqChangeAt) > STALL_MS
        || Date.now() - lastSeqChangeAt > STALL_MS;
      if (frozen) this.setStatus('stalled', 'No new frames from the game');
    }, 1000);

    stream.on('data', (frame) => {
      lastFrameAt = Date.now();
      const seq = frame.header ? frame.header.sequence : null;
      if (seq !== this.lastSequence) lastSeqChangeAt = Date.now();
      this.lastSequence = seq;

      const tracked = frame.actor && frame.actor.state && frame.actor.state.tracked_contract;
      if (tracked) {
        if (tracked.details) {
          this.contract = tracked.details;
          this.contractRevision = tracked.revision;
        }
        frame.contract = this.contract;
      } else {
        this.contract = null;
        this.contractRevision = null;
      }

      const first = this.status.state !== 'connected';
      this.setStatus('connected');
      if (first) this.emit('connected');
      this.emit('frame', frame);
    });

    const onEnd = (err) => {
      if (this.stream !== stream) return;
      this.stream = null;
      clearInterval(this.stallTimer);
      if (!this.wanted) return;
      const code = err ? err.code : null;
      if (code === grpc.status.UNAUTHENTICATED) {
        // A retry with the same passphrase can only fail again.
        this.wanted = false;
        this.setStatus('auth_failed', 'The game rejected the passphrase');
        return;
      }
      let detail = 'Game not reachable. Is it running with Game Telemetry set to Yes?';
      if (code === grpc.status.RESOURCE_EXHAUSTED) detail = 'Too many wrong passphrases, retrying';
      else if (err && code !== grpc.status.UNAVAILABLE && code !== grpc.status.CANCELLED) {
        detail = `${grpc.status[code] || 'ERROR'}: ${err.details || err.message}`;
      } else if (!err) detail = 'The game closed the stream, reconnecting';
      this.setStatus('waiting', detail);
      this.retryTimer = setTimeout(() => this.openStream(), RETRY_MS);
    };
    stream.on('error', onEnd);
    stream.on('end', () => onEnd(null));
  }

  unary(method, request) {
    return new Promise((resolve, reject) => {
      if (!this.client) return reject(new Error('Not connected'));
      const deadline = new Date(Date.now() + 5000);
      this.client[method](request, this.meta, { deadline }, (err, res) => {
        if (err) {
          if (err.code === grpc.status.UNAUTHENTICATED && this.wanted) {
            this.wanted = false;
            this.setStatus('auth_failed', 'The game rejected the passphrase');
          }
          const e = new Error(err.details || err.message);
          e.code = grpc.status[err.code] || String(err.code);
          return reject(e);
        }
        resolve(res);
      });
    });
  }

  async listActions() {
    const res = await this.unary('ListTriggerableActions', {});
    return (res.actions || []).map((a) => ({
      action_name: a.action_name,
      category: a.category || '',
      holdable: !!a.holdable,
    }));
  }

  // One call = one press. holdMs only for actions the game lists as holdable.
  async trigger(actionName, holdMs) {
    const req = { action_name: actionName };
    if (holdMs && holdMs > 0) req.hold_ms = Math.min(Math.round(holdMs), 10000);
    const res = await this.unary('TriggerGameAction', req);
    const status = String(res.status || '').replace(STATUS_PREFIX, '').toLowerCase() || 'unspecified';
    return { status, message: res.message || '' };
  }
}

module.exports = { TelemetryClient, loadProto, PROTO_ROOT };
