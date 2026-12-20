// The Windows speech engine: drives build/helm-voice.exe (the recogniser built into
// Windows), which only ever recognises the command phrases it is given.
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const HELPER = path.join(__dirname, '..', 'build', 'helm-voice.exe');

// The Windows recogniser reads text as ordinary English, so abbreviations are
// spelled the way they are said.
const SPOKEN = { vtol: 'vee tol', mobiglass: 'mobi glass' };
function spokenForm(phrase) {
  return phrase.split(/\s+/).map((w) => {
    if (SPOKEN[w.toLowerCase()]) return SPOKEN[w.toLowerCase()];
    if (/^[A-Z]{2,5}$/.test(w)) return w.split('').join(' ');
    return w;
  }).join(' ');
}

class WindowsVoice extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.ready = false;
    this.listening = false;
    this.bySpoken = {};
    this.grammarFile = path.join(os.tmpdir(), `helm-grammar-${process.pid}.txt`);
  }

  static available() { return fs.existsSync(HELPER); }

  start() {
    if (this.proc) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      if (!WindowsVoice.available()) return reject(new Error('The Windows speech helper is missing'));
      const proc = spawn(HELPER, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      this.proc = proc;
      proc.on('error', (e) => { this.proc = null; reject(e); });
      proc.on('exit', () => {
        if (this.proc === proc) { this.proc = null; this.ready = false; this.listening = false; this.emit('exit'); }
      });
      readline.createInterface({ input: proc.stdout }).on('line', (line) => {
        let m;
        try { m = JSON.parse(line); } catch { return; }
        if (m.type === 'started') { this.ready = true; this.recognizer = m.recognizer; resolve(m); }
        if (m.type === 'error' && m.fatal) reject(new Error(m.message));
        if (m.type === 'listening') this.listening = true;
        if (m.type === 'done') this.listening = false;
        if (m.type === 'result' || m.type === 'rejected') m.entry = this.bySpoken[String(m.text).toLowerCase()] || null;
        this.emit('event', m);
      });
    });
    return this.starting;
  }

  write(line) { if (this.proc) this.proc.stdin.write(`${line}\n`); }

  // lookup: the phrase book's { lowercased phrase -> entry }
  setPhrases(lookup) {
    this.bySpoken = {};
    const lines = [];
    for (const entry of Object.values(lookup)) {
      const spoken = spokenForm(entry.phrase);
      if (this.bySpoken[spoken.toLowerCase()]) continue;
      this.bySpoken[spoken.toLowerCase()] = entry;
      lines.push(spoken);
    }
    fs.writeFileSync(this.grammarFile, lines.join('\n'), 'utf8');
    this.write(`GRAMMAR ${this.grammarFile}`);
  }

  listen(timeoutMs = 6000) { this.write(`LISTEN ${timeoutMs}`); }
  listenWave(file) { this.write(`WAV ${file}`); }
  cancel() { this.write('CANCEL'); }

  stop() {
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    this.listening = false;
    if (proc) { try { proc.stdin.write('QUIT\n'); } catch { /* gone */ } setTimeout(() => proc.kill(), 500).unref(); }
    try { fs.unlinkSync(this.grammarFile); } catch { /* none */ }
  }
}

module.exports = { WindowsVoice, spokenForm, HELPER };
