// Local speech-to-text: Whisper (base.en) through transformers.js / ONNX Runtime.
// The model ships in ./models, remote downloads are switched off, so audio and
// text never leave this PC.
const path = require('path');
const fs = require('fs');
const os = require('os');

const MODEL_ID = 'whisper-base.en';
const MODEL_ROOT = path.join(__dirname, '..', 'models');
const SAMPLE_RATE = 16000;

let pipe = null;
let loading = null;
let shortRoot;

// ONNX Runtime cannot open files past the Windows 260-character path limit, so when
// Helm is installed somewhere deep the model is copied once to a short folder.
function modelRoot(shortDir) {
  const longest = path.join(MODEL_ROOT, MODEL_ID, 'onnx', 'decoder_model_merged_quantized.onnx');
  if (longest.length < 240) return MODEL_ROOT;
  const root = path.join(shortDir || os.tmpdir(), 'helm-models');
  const copied = path.join(root, MODEL_ID, 'onnx', 'decoder_model_merged_quantized.onnx');
  if (!fs.existsSync(copied) || fs.statSync(copied).size !== fs.statSync(longest).size) {
    fs.cpSync(path.join(MODEL_ROOT, MODEL_ID), path.join(root, MODEL_ID), { recursive: true });
  }
  return root;
}

function load(shortDir) {
  if (shortDir) shortRoot = shortDir;
  if (!loading) {
    loading = (async () => {
      if (!fs.existsSync(path.join(MODEL_ROOT, MODEL_ID, 'config.json'))) {
        throw new Error('The speech model is missing from the models folder');
      }
      const root = modelRoot(shortRoot);
      const t = await import('@huggingface/transformers');
      t.env.allowRemoteModels = false;
      t.env.allowLocalModels = true;
      t.env.localModelPath = root;
      pipe = await t.pipeline('automatic-speech-recognition', MODEL_ID, { dtype: 'q8' });
      return true;
    })();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

// Frees the model's memory (used when the Windows engine is chosen instead).
async function unload() {
  const p = pipe;
  const l = loading;
  pipe = null;
  loading = null;
  if (l) await l.catch(() => {});
  const live = p || pipe;
  pipe = null;
  if (live) await live.dispose().catch(() => {});
}

// samples: Float32Array, mono, 16 kHz, -1..1
async function transcribe(samples) {
  await load();
  // A little silence either side stops very short commands being clipped.
  const pad = SAMPLE_RATE / 4;
  const padded = new Float32Array(samples.length + pad * 2);
  padded.set(samples, pad);
  const out = await pipe(padded);
  return String(out.text || '').trim();
}

// Reads a 16-bit PCM .wav and resamples to 16 kHz mono. Used by the tests.
function readWav(file) {
  const b = fs.readFileSync(file);
  let p = 12; let rate = 0; let channels = 1; let data = null;
  while (p < b.length - 8) {
    const id = b.toString('ascii', p, p + 4);
    const len = b.readUInt32LE(p + 4);
    if (id === 'fmt ') { channels = b.readUInt16LE(p + 10); rate = b.readUInt32LE(p + 12); }
    if (id === 'data') { data = b.subarray(p + 8, Math.min(b.length, p + 8 + len)); break; }
    p += 8 + len + (len % 2);
  }
  if (!data || !rate) throw new Error(`Not a PCM wav file: ${file}`);
  const n = Math.floor(data.length / 2 / channels);
  const src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = data.readInt16LE(i * 2 * channels) / 32768;
  const m = Math.floor(n * SAMPLE_RATE / rate);
  const out = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    const x = i * rate / SAMPLE_RATE;
    const j = Math.floor(x);
    const next = j + 1 < n ? src[j + 1] : src[j];
    out[i] = src[j] + (x - j) * (next - src[j]);
  }
  return out;
}

module.exports = { load, unload, transcribe, readWav, SAMPLE_RATE };
