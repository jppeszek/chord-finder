// Chord detection: samples -> spectrum -> notes -> 12 pitch classes -> chord.
// No browser APIs here, so the tests run exactly what the app runs.
import { CHORDS } from './theory.js';

export const FFT_SIZE = 16384; // ~0.35 s: long enough to tell low semitones apart
const LOW_MIDI = 28;
const HIGH_MIDI = 100;
const NO_CHORD_SCORE = 0.74;
const PEAK_TO_NOISE = 5; // how far a peak must stand above the noise around it
const FAINTEST = 0.0003; // amplitude (full scale = 1) below which a note is ignored
const FULL_BAR = 0.004; // amplitude from which the bars use their full height
const HUM_LIMIT = 0.002; // louder steady tones are music, not hum
const HUM_BLOCK = 3; // seconds; how often the hum level is updated
const AMPLITUDE = 4 / FFT_SIZE; // FFT magnitude to sine amplitude, allowing for the window
const CELLS = 3 * 110; // noise tracking works in thirds of a semitone
const NOTE_MEMORY = 3; // seconds within which single notes can spell a chord
const CHORD_MEMORY = 1.8; // seconds of melody that matter for the chord (time constant)
const KEY_MEMORY = 20; // the same for the key
const MELODY_PAUSE = 1.5; // seconds of silence that end a phrase
const KEY_DOUBT = 0.1; // higher = consider more keys besides the likeliest
const CURRENT_NOTE = 0.15; // bonus for chords containing the note sounding now
const CHANGE_MARGIN = 0.15; // how much better another chord must suit the melody
const SPELLED_MARGIN = 0.4; // the same, when the notes have spelled out the current chord
const CONFIRM = 0.12; // seconds a new chord must last, to skip blends of the old and new one

const hann = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
const cosTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT_SIZE));
const sinTable = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT_SIZE));
const bitReverse = (() => {
  const bits = Math.log2(FFT_SIZE);
  return Uint32Array.from({ length: FFT_SIZE }, (_, i) => {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    return r;
  });
})();

function magnitudes(samples) {
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) re[bitReverse[i]] = samples[i] * hann[i];
  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = cosTable[k * step];
        const s = sinTable[k * step];
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  const out = new Float64Array(FFT_SIZE / 2);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i], im[i]);
  return out;
}

/** Spectral peaks as fractional MIDI pitches with amplitudes. */
function findPeaks(mag, sampleRate) {
  const hz = sampleRate / FFT_SIZE;
  const from = Math.max(2, Math.floor(40 / hz));
  const to = Math.min(mag.length - 2, Math.ceil(2700 / hz));
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, mag[i]);
  const peaks = [];
  for (let i = from; i < to; i++) {
    if (mag[i] < max * 0.01 || mag[i] <= mag[i - 1] || mag[i] < mag[i + 1]) continue;
    // A note stands clear of its surroundings; drums and noise do not.
    // The median ignores neighbouring notes, so dense chords are not affected.
    const around = [];
    for (let d = 5; d <= 20; d++) around.push(mag[Math.abs(i - d)], mag[i + d] ?? 0);
    around.sort((a, b) => a - b);
    if (mag[i] < around[16] * PEAK_TO_NOISE) continue;
    const a = Math.log(mag[i - 1] + 1e-12);
    const b = Math.log(mag[i] + 1e-12);
    const c = Math.log(mag[i + 1] + 1e-12);
    const offset = (a - c) / (2 * (a - 2 * b + c) || 1);
    peaks.push({ bin: i, midi: 69 + 12 * Math.log2(((i + offset) * hz) / 440), amp: mag[i] * AMPLITUDE });
  }
  return peaks;
}

const normalize = (v) => {
  const max = Math.max(...v);
  return max > 0 ? v.map((x) => x / max) : v;
};

// How common each scale step is in major and minor music (Krumhansl's key profiles).
const KEY_PROFILES = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};
// Bonus for the chords usually used in each key: "steps above the key note:chord type".
const KEY_CHORDS = {
  major: { '0:maj': 0.28, '7:maj': 0.24, '5:maj': 0.22, '9:min': 0.14, '2:min': 0.14, '4:min': 0.08 },
  minor: { '0:min': 0.28, '7:maj': 0.22, '5:min': 0.22, '8:maj': 0.14, '3:maj': 0.14, '10:maj': 0.14, '7:min': 0.1 },
};
const SPELLED = ['maj', 'min', '7', 'maj7', 'm7', 'dim', 'aug', 'm7b5', 'dim7'];

/** Finds chords for notes played one at a time: the chord they spell, or else one that suits the melody. */
class Harmonizer {
  constructor(chords) {
    this.chords = chords.filter((c) => SPELLED.includes(c.quality.id));
    this.triads = chords.filter((c) => c.quality.basic);
    this.time = 0;
    this.heardFor = new Array(12).fill(0);
    this.used = new Array(12).fill(false); // already counted since it started sounding
    this.history = new Array(12).fill(0); // long memory, for the key
    this.keys = [];
    this.forget();
  }

  forget() {
    this.weight = new Array(12).fill(0); // short memory, for the chord
    this.notes = []; // { pc, last }, oldest first: candidates for spelling a chord
    this.chord = null;
    this.spelled = false;
    this.caseForChange = 0;
    this.latest = null;
    this.lastHeard = -Infinity;
  }

  update(chroma, soundingChord, dt, patience) {
    this.time += dt;
    const sounding = chroma.flatMap((c, pc) => (c > 0.5 ? [pc] : []));
    for (let pc = 0; pc < 12; pc++) {
      this.heardFor[pc] = sounding.includes(pc) ? this.heardFor[pc] + dt : 0;
      if (!this.heardFor[pc]) this.used[pc] = false;
      else if (soundingChord) this.used[pc] = true;
      this.weight[pc] *= Math.exp(-dt / CHORD_MEMORY);
      this.history[pc] *= Math.exp(-dt / KEY_MEMORY);
    }
    if (soundingChord) {
      for (const pc of soundingChord.tones) this.history[pc] += dt / 2;
      return this.forget();
    }
    if (sounding.length) this.lastHeard = this.time;
    if (this.time - this.lastHeard > MELODY_PAUSE) return this.forget();
    this.notes = this.notes.filter((n) => this.time - n.last < NOTE_MEMORY);

    // Two at once is one note blending into the next.
    let spelled = null;
    for (const pc of sounding.length <= 2 ? sounding : []) {
      if (this.heardFor[pc] < CONFIRM) continue;
      const known = this.notes.find((n) => n.pc === pc);
      if (known) known.last = this.time;
      if (!this.used[pc]) {
        this.used[pc] = true;
        this.latest = pc;
        if (!known) spelled = this.addNote(pc) ?? spelled;
      }
      if (pc === this.latest) {
        this.weight[pc] += dt;
        this.history[pc] += dt;
      }
    }
    if (this.latest === null) return;
    this.keys = this.findKeys();
    if (spelled) this.setChord(spelled, true);
    else this.fitMelody(dt, patience);
  }

  /** Returns a chord if the latest notes now spell one exactly; older ones were passing notes. */
  addNote(pc) {
    if (this.spelled && !this.chord.tones.includes(pc)) {
      // Either the chord grows (G to G7) or it is being left: keep only the notes foreign to it.
      const grown = this.find([...this.chord.tones, pc], this.chord.root);
      if (grown?.root !== this.chord.root) this.notes = this.notes.filter((n) => !this.chord.tones.includes(n.pc));
    }
    this.notes.push({ pc, last: this.time });
    for (let from = 0; from <= this.notes.length - 3; from++) {
      const notes = this.notes.slice(from);
      const chord = this.find(notes.map((n) => n.pc), this.spelled ? this.chord.root : notes[0].pc);
      if (chord) {
        this.notes = notes;
        return chord;
      }
    }
    return null;
  }

  find(pcs, preferredRoot) {
    const matches = this.chords.filter((c) => c.tones.length === pcs.length && pcs.every((pc) => c.tones.includes(pc)));
    return matches.find((c) => c.root === preferredRoot) ?? matches[0] ?? null;
  }

  /** How likely each key is, from how well its profile correlates with everything played lately. */
  findKeys() {
    const centred = (v) => {
      const mean = v.reduce((a, b) => a + b) / 12;
      const norm = Math.hypot(...v.map((x) => x - mean)) || 1;
      return v.map((x) => (x - mean) / norm);
    };
    const played = centred(this.history);
    const keys = [];
    for (const mode of ['major', 'minor']) {
      const profile = centred(KEY_PROFILES[mode]);
      for (let root = 0; root < 12; root++) {
        const match = profile.reduce((sum, x, i) => sum + x * played[(root + i) % 12], 0);
        keys.push({ root, mode, chance: Math.exp(match / KEY_DOUBT) });
      }
    }
    const total = keys.reduce((sum, k) => sum + k.chance, 0);
    return keys.map((k) => ({ ...k, chance: k.chance / total })).sort((a, b) => b.chance - a.chance);
  }

  /** Share of the recent melody inside the chord, plus how usual the chord is in the likely keys. */
  suits(chord) {
    const total = this.weight.reduce((a, b) => a + b) || 1;
    const inside = chord.tones.reduce((sum, t) => sum + this.weight[t], 0) / total;
    const usual = this.keys.reduce((sum, key) => {
      const step = (chord.root - key.root + 12) % 12;
      return sum + key.chance * (KEY_CHORDS[key.mode][`${step}:${chord.quality.id}`] ?? 0);
    }, 0);
    const current = chord.tones.includes(this.latest) ? CURRENT_NOTE : 0;
    return inside + usual + current + (this.weight[chord.root] > 0.05 ? 0.06 : 0);
  }

  ranked() {
    return this.triads
      .map((chord) => ({ chord, score: Math.min(1, this.suits(chord) / 1.49) }))
      .sort((a, b) => b.score - a.score);
  }

  fitMelody(dt, patience) {
    // One note says nothing about the harmony until the key is known.
    const heard = (memory, least) => memory.filter((w) => w > least).length;
    if (!this.chord && heard(this.weight, 0.05) < 2 && heard(this.history, 0.1) < 4) return;
    const [best] = this.ranked();
    if (!this.chord) return this.setChord(best.chord, false);
    // A much better chord takes over soon, a slightly better one only if it stays better.
    const margin = this.spelled ? SPELLED_MARGIN : CHANGE_MARGIN;
    const lead = this.suits(best.chord) - this.suits(this.chord) - margin;
    this.caseForChange = lead > 0 ? this.caseForChange + lead * dt : 0;
    if (this.caseForChange > patience) this.setChord(best.chord, false);
  }

  setChord(chord, spelled) {
    this.caseForChange = 0;
    this.chord = chord;
    this.spelled = spelled;
  }
}

export class ChordDetector {
  constructor(sampleRate, { vocabulary = 'full', steadiness = 0.05, patience = 0.03, harmonize = true } = {}) {
    this.sampleRate = sampleRate;
    this.steadiness = steadiness; // evidence (score x seconds) needed to change chord
    this.patience = patience; // the same for chords suggested for a melody
    this.harmonize = harmonize; // false = only chords whose notes sound together
    this.setVocabulary(vocabulary);
    this.tuning = { x: 0, y: 0 };
    this.lastCells = new Float64Array(CELLS); // peak amplitudes in the previous frame
    this.hum = { time: 0, level: new Float64Array(FFT_SIZE / 2), previous: new Float64Array(FFT_SIZE / 2), logSum: new Float64Array(FFT_SIZE / 2) };
    this.reset();
  }

  setVocabulary(vocabulary) {
    this.chords = vocabulary === 'basic' ? CHORDS.filter((c) => c.quality.basic) : CHORDS;
    this.reset();
  }

  setHarmonize(on) {
    this.harmonize = on;
    this.harmonizer.forget();
  }

  reset() {
    this.belief = new Float64Array(this.chords.length + 1); // last entry = "no chord"
    this.belief.fill(-this.steadiness);
    this.belief[this.chords.length] = 0;
    this.bass = new Array(12).fill(0);
    this.current = null;
    this.held = 0;
    this.candidate = null;
    this.candidateFor = 0;
    this.lastNote = null;
    this.noteFor = 0;
    this.harmonizer = new Harmonizer(this.chords);
  }

  /** Feed the latest FFT_SIZE samples; dt is the time since the previous call, in seconds. */
  process(samples, dt) {
    let energy = 0;
    for (const s of samples) energy += s * s;
    const level = Math.sqrt(energy / samples.length);
    const { chroma, bass, loudest } = this.notes(samples, dt);
    const silent = loudest === 0;
    // 0 to 1: keeps faint sounds from filling the bars, since chroma is relative to the loudest note.
    const presence = silent ? 0 : Math.min(1, Math.log(loudest / FAINTEST) / Math.log(FULL_BAR / FAINTEST));

    const norm = Math.hypot(...chroma) || 1;
    const scores = this.chords.map(({ root, tones, quality }) => {
      const match = tones.reduce((sum, t) => sum + chroma[t], 0) / (norm * Math.sqrt(tones.length));
      return match - quality.penalty + 0.06 * bass[root];
    });

    const none = this.chords.length;
    // One lone note (plus its faint harmonics) is not a chord.
    const heard = chroma.flatMap((c, i) => (c > 0.3 ? [i] : []));
    const lone = heard.length < 2;
    const single = heard.length === 1 ? heard[0] : null;
    this.noteFor = single === this.lastNote ? this.noteFor + dt : 0;
    this.lastNote = single;
    const { belief } = this;
    // Only resist changing from one chord to another: after silence the first chord should show at once.
    const steadiness = this.current ? this.steadiness : Math.min(this.steadiness, 0.03);
    for (let i = 0; i <= none; i++) {
      const score = i === none ? (silent || lone ? 1.2 : NO_CHORD_SCORE) : scores[i];
      belief[i] = Math.max(belief[i], -steadiness) + score * Math.min(dt, 0.2);
    }
    const top = Math.max(...belief);
    for (let i = 0; i <= none; i++) belief[i] -= top;

    const best = belief.indexOf(0);
    const leader = best === none ? null : this.chords[best];
    this.candidateFor = leader === this.candidate ? this.candidateFor + dt : 0;
    this.candidate = leader;
    const chord = this.candidateFor >= CONFIRM ? leader : this.current;
    this.held = chord === this.current ? this.held + dt : 0;
    this.current = chord;
    // Right after a change the window still holds the previous chord's bass, so start over.
    const settled = this.held > 0.3;
    const mix = Math.min(1, dt / 0.25);
    this.bass = this.bass.map((b, i) => (settled ? b + (bass[i] - b) * mix : 0));

    const { harmonizer } = this;
    if (this.harmonize) harmonizer.update(chroma, chord, dt, this.patience);
    const melody = {
      chord: harmonizer.chord, spelled: harmonizer.spelled, latest: harmonizer.latest, key: harmonizer.keys[0] ?? null,
    };
    const ranked = harmonizer.chord ? harmonizer.ranked() : this.chords
      .map((c, i) => ({ chord: c, score: Math.max(0, Math.min(1, scores[i])) }))
      .sort((a, b) => b.score - a.score);

    // Only reported when no chord is, and once steady: noise throws up random notes.
    const note = !chord && this.noteFor >= CONFIRM ? single : null;

    return { chord, note, melody, bass: chord && this.steadyBass(chord, settled, dt), chroma, presence, level, silent, ranked, cents: this.cents() };
  }

  /** The bass of the next chord arrives just before the chord changes, so a new bass must last. */
  steadyBass(chord, settled, dt) {
    if (!settled) {
      this.shownBass = chord.root;
      this.bassFor = 0;
      return chord.root;
    }
    const bass = this.slashBass(chord);
    this.bassFor = bass === this.shownBass ? 0 : this.bassFor + dt;
    if (this.bassFor > 0.35) {
      this.shownBass = bass;
      this.bassFor = 0;
    }
    return this.shownBass;
  }

  slashBass(chord) {
    const bass = this.bass.indexOf(Math.max(...this.bass));
    return this.bass[bass] > 0.6 && this.bass[chord.root] < 0.5 * this.bass[bass] && chord.tones.includes(bass)
      ? bass : chord.root;
  }

  cents() {
    return (Math.atan2(this.tuning.y, this.tuning.x) / (2 * Math.PI)) * 100;
  }

  /** Drop one-frame flashes (random noise) and faint tones that never stop (mains hum, fans). */
  withoutNoise(peaks, mag, dt) {
    const cellOf = ({ midi }) => Math.round(midi * 3);
    const cells = new Float64Array(CELLS);
    for (const peak of peaks) {
      // Mark the neighbours too, because a measured pitch wobbles slightly.
      for (let c = cellOf(peak) - 1; c <= cellOf(peak) + 1; c++) cells[c] = Math.max(cells[c], peak.amp);
    }

    // The geometric mean is high only for frequencies that sound all the time; music pauses.
    const { hum, lastCells } = this;
    hum.time += dt;
    for (let i = 0; i < mag.length; i++) hum.logSum[i] += Math.log(mag[i] * AMPLITUDE + 1e-9) * dt;
    if (hum.time >= HUM_BLOCK) {
      // Two blocks in a row, so that a quiet chord is not learned as soon as it starts.
      const latest = hum.logSum.map((sum) => Math.exp(sum / hum.time));
      hum.level = latest.map((now, i) => {
        const level = Math.min(now, hum.previous[i]);
        return level < HUM_LIMIT ? level : 0;
      });
      hum.previous = latest;
      hum.logSum.fill(0);
      hum.time = 0;
    }

    this.lastCells = cells;
    return peaks.filter((peak) => {
      // Notes wobble while chords blend, so only look for flashes when no chord is sounding.
      const lasting = this.current || lastCells[cellOf(peak)] > 0;
      const humHere = Math.max(hum.level[peak.bin - 1], hum.level[peak.bin], hum.level[peak.bin + 1]);
      return lasting && peak.amp > 2.5 * humHere;
    });
  }

  notes(samples, dt) {
    const mag = magnitudes(samples);
    const peaks = this.withoutNoise(findPeaks(mag, this.sampleRate), mag, dt);

    // Follow recordings and instruments that are not tuned to A = 440 Hz.
    let x = 0, y = 0, total = 0;
    for (const { midi, amp } of peaks) {
      x += amp * Math.cos(2 * Math.PI * midi);
      y += amp * Math.sin(2 * Math.PI * midi);
      total += amp;
    }
    if (total > 0) {
      this.tuning.x += 0.05 * (x / total - this.tuning.x);
      this.tuning.y += 0.05 * (y / total - this.tuning.y);
    }
    const shift = this.cents() / 100;

    const pitch = new Float64Array(HIGH_MIDI + 1);
    for (const { midi, amp } of peaks) {
      const p = Math.round(midi - shift);
      if (p < LOW_MIDI || p > HIGH_MIDI) continue;
      const off = midi - shift - p;
      pitch[p] = Math.max(pitch[p], amp * Math.exp(-((off / 0.3) ** 2)));
    }

    // Remove the overtones each note is expected to add (e.g. the G and E above a low C).
    for (let p = LOW_MIDI; p <= HIGH_MIDI; p++) {
      for (let h = 2; h <= 8; h++) {
        const q = p + Math.round(12 * Math.log2(h));
        if (q <= HIGH_MIDI) pitch[q] = Math.max(0, pitch[q] - pitch[p] * 0.6 ** (h - 1));
      }
    }

    const chroma = new Array(12).fill(0);
    const bass = new Array(12).fill(0);
    const loudest = Math.max(...pitch);
    if (loudest < FAINTEST) return { chroma, bass, loudest: 0 };
    let lowest = -1;
    for (let p = LOW_MIDI; p <= HIGH_MIDI; p++) {
      const strength = Math.sqrt(pitch[p] / loudest);
      const weight = p > 76 ? Math.max(0.15, 1 - (p - 76) / 20) : 1;
      chroma[p % 12] += strength * weight;
      if (p < 57 && strength > 0.45) {
        if (lowest < 0) lowest = p;
        bass[p % 12] = Math.max(bass[p % 12], strength * 0.8 ** (p - lowest));
      }
    }
    return { chroma: normalize(chroma.map((c) => Math.min(c, 1.5))), bass: normalize(bass), loudest };
  }
}
