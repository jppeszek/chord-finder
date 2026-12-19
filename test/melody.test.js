import test from 'node:test';
import assert from 'node:assert/strict';
import { ChordDetector, FFT_SIZE } from '../src/detector.js';
import { SHARPS, chordName } from '../src/theory.js';
import { RATE, concat, melody, synth } from './synth.js';

const HOP = RATE / 20;
function run(audio, options) {
  const detector = new ChordDetector(RATE, options);
  const padded = concat(new Float32Array(FFT_SIZE), audio);
  const frames = [];
  for (let end = FFT_SIZE + HOP; end <= padded.length; end += HOP) {
    const r = detector.process(padded.subarray(end - FFT_SIZE, end), 0.05);
    const chord = r.chord ?? r.melody.chord;
    frames.push({ ...r, t: (end - FFT_SIZE) / RATE, name: chord ? chordName(chord, SHARPS) : 'N' });
  }
  return frames;
}
const names = (audio, options) => run(audio, options).map((f) => f.name).filter((n, i, all) => n !== 'N' && n !== all[i - 1]);

const CASES = {
  'C E G': [[60, 64, 67], ['C']],
  'G C E (any order)': [[55, 60, 64], ['C']],
  'A C E': [[57, 60, 64], ['Am']],
  'C up and down': [[60, 64, 67, 72, 67, 64, 60], ['C']],
  'C then Am': [[60, 64, 67, 64, 57, 60, 64, 60], ['C', 'Am']],
  'G7 grows from G': [[55, 59, 62, 65], ['G', 'G7']],
  'a passing note keeps the chord': [[60, 64, 67, 65, 64, 60, 67], ['C']],
  'two notes': [[60, 64, 60, 64], ['C']],
  'two notes, minor': [[57, 60, 57, 60], ['Am']],
  'one repeated note': [[60, 60, 60, 60], []],
};
for (const [label, [notes, expected]] of Object.entries(CASES)) {
  test(`notes one by one: ${label}`, () => {
    for (const gap of [0.35, 0.5, 0.8]) assert.deepEqual(names(melody(notes, gap)), expected, `${gap} s apart`);
  });
}

test('notes one by one: C, then F, then G', () => {
  for (const gap of [0.35, 0.5, 0.8]) {
    const found = names(melody([60, 64, 67, 60, 65, 69, 72, 69, 67, 71, 74, 71], gap));
    // C may come back briefly on the way from F to G.
    assert.match(found.join(' '), /^C F (C )?G$/, `${gap} s apart`);
  }
});

test('a scale gets chords from its key and ends at home', () => {
  for (const gap of [0.35, 0.5, 0.8]) {
    const found = names(melody([60, 62, 64, 65, 67, 65, 64, 62, 60], gap));
    assert.ok(found.every((n) => ['C', 'Dm', 'Em', 'F', 'G', 'Am'].includes(n)), `${found}`);
    assert.equal(found.at(-1), 'C', `${gap} s apart: ${found}`);
  }
});

test('Twinkle Twinkle gets its usual chords', () => {
  const tune = [60, 60, 67, 67, 69, 69, 67, 67, 65, 65, 64, 64, 62, 62, 60, 60];
  for (const up of [0, 2, 7]) {
    const at = run(melody(tune.map((n) => n + up), 0.5), { patience: 0.01 });
    // Read near the end of each two-note group, when both notes have been heard.
    const chords = [1, 2, 4, 5].map((group) => at.find((f) => f.t >= group + 1.2).name);
    const name = (step, suffix = '') => SHARPS[(step + up) % 12] + suffix;
    // Under the sixth note of the key, IV and its relative minor vi are both usual.
    const usual = [[name(0)], [name(5), name(9, 'm')], [name(5)], [name(0)]];
    chords.forEach((c, i) => assert.ok(usual[i].includes(c), `${chords} transposed by ${up}`));
  }
});

test('suggested chords do not change on every note', () => {
  const ode = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62, 62];
  const changes = (patience) => names(melody(ode, 0.5), { patience }).length;
  const [fast, balanced, steady] = [0.01, 0.03, 0.08].map(changes);
  console.log(`chords over ${ode.length} notes: fast ${fast}, balanced ${balanced}, steady ${steady}`);
  assert.ok(balanced <= ode.length / 3 && steady <= balanced && balanced <= fast);
});

test('the chord appears soon after the third note', () => {
  const at = run(melody([60, 64, 67], 0.5)).find((f) => f.name === 'C').t;
  assert.ok(at < 1.5, `${at}`);
});

test('notes are forgotten after a pause', () => {
  assert.deepEqual(names(melody([60, 64, ...Array(8).fill(null), 67], 0.5)), ['C']);
  assert.equal(run(concat(melody([60, 64, 67], 0.5), new Float32Array(RATE * 2))).at(-1).name, 'N');
});

test('basic vocabulary applies to single notes too', () => {
  assert.deepEqual(names(melody([55, 59, 62, 65], 0.5), { vocabulary: 'basic' }), ['G']);
});

test('a strummed chord takes over from single notes', () => {
  assert.deepEqual(names(concat(melody([60, 64, 67], 0.5), synth([45, 57, 60, 64], 1.5))), ['C', 'Am']);
});

test('chords-only mode leaves single notes as notes but still names chords', () => {
  const frames = run(concat(melody([60, 64, 67, 65], 0.5), synth([45, 57, 60, 64], 1.5)), { harmonize: false });
  assert.deepEqual(frames.map((f) => f.name).filter((n, i, all) => n !== 'N' && n !== all[i - 1]), ['Am']);
  assert.deepEqual([...new Set(frames.map((f) => f.note).filter((n) => n !== null))], [0, 4, 7, 5]);
});

test('the mode can change while playing', () => {
  const detector = new ChordDetector(RATE);
  const audio = concat(new Float32Array(FFT_SIZE), melody([60, 64, 67, 60, 64, 67, 60, 64, 67], 0.5));
  const seen = { before: 0, off: 0, after: 0 };
  for (let end = FFT_SIZE + HOP; end <= audio.length - RATE; end += HOP) {
    const t = (end - FFT_SIZE) / RATE;
    const part = t < 1.6 ? 'before' : t < 2.5 ? 'off' : 'after';
    if (detector.harmonize !== (part !== 'off')) detector.setHarmonize(part !== 'off');
    if (detector.process(audio.subarray(end - FFT_SIZE, end), 0.05).melody.chord) seen[part]++;
  }
  assert.ok(seen.before > 0 && seen.off === 0 && seen.after > 0, JSON.stringify(seen));
});
