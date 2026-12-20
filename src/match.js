// Matches a free-speech transcript to the closest command phrase.
// Accepts only a clear winner: close enough, and clearly ahead of any phrase
// that belongs to a different action.

const NUMBERS = { 0: 'zero', 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine' };

function normalise(text) {
  let t = String(text).toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ') // [BLANK_AUDIO], (music)
    .replace(/[-_/]/g, ' ')
    .replace(/\bg ?4\b/g, 'g force')          // "G-force" is often written "G4"
    .replace(/\bv ?t[oua]l{1,2}\b/g, 'vtol')   // "V-Tol", "V toll"
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(/\d/g, (d) => ` ${NUMBERS[d]} `)
    .replace(/\s+/g, ' ').trim();
  // "s c m" and "scm" should compare equal: join runs of single letters.
  t = t.replace(/\b([a-z])(?: ([a-z]))+\b/g, (m) => (m.split(' ').every((w) => w.length === 1) ? m.replace(/ /g, '') : m));
  return t;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

function ratio(a, b) {
  const max = Math.max(a.length, b.length);
  return max ? 1 - levenshtein(a, b) / max : 0;
}

// Word breaks are unreliable in transcripts ("mobi glass" / "mobiglass"), so also compare without them.
function similarity(a, b) {
  return Math.max(ratio(a, b), ratio(a.replace(/ /g, ''), b.replace(/ /g, '')));
}

// lookup: { "lowercased phrase": { action, holdMs, phrase } }
function matchTranscript(transcript, lookup, { minScore = 0.8, minMargin = 0.08 } = {}) {
  const heard = normalise(transcript);
  if (!heard) return { heard, match: null, score: 0 };
  let best = null;
  const bestByTarget = {};
  for (const entry of Object.values(lookup)) {
    const score = similarity(heard, normalise(entry.phrase));
    const target = `${entry.action}|${entry.holdMs}`;
    if (!(target in bestByTarget) || score > bestByTarget[target]) bestByTarget[target] = score;
    if (!best || score > best.score) best = { entry, score, target };
  }
  if (!best) return { heard, match: null, score: 0 };
  let rival = 0;
  for (const [target, score] of Object.entries(bestByTarget)) if (target !== best.target && score > rival) rival = score;
  const ok = best.score >= minScore && (best.score === 1 || best.score - rival >= minMargin);
  return { heard, match: ok ? best.entry : null, closest: best.entry, score: best.score, rival };
}

module.exports = { normalise, similarity, matchTranscript };
