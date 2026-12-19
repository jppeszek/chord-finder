import test from 'node:test';
import assert from 'node:assert/strict';
import { ChordDetector, FFT_SIZE } from '../src/detector.js';
import { CHORDS, QUALITIES, SHARPS, chordName, guitarVoicing } from '../src/theory.js';
import { RATE, concat, synth } from './synth.js';

const HOP = RATE / 20;

function run(audio, options) {
  const detector = new ChordDetector(RATE, options);
  const padded = concat(new Float32Array(FFT_SIZE), audio);
  const frames = [];
  for (let end = FFT_SIZE + HOP; end <= padded.length; end += HOP) {
    const r = detector.process(padded.subarray(end - FFT_SIZE, end), 0.05);
    frames.push({ t: (end - FFT_SIZE) / RATE, name: r.chord ? chordName(r.chord, SHARPS, r.bass) : 'N', ...r });
  }
  return frames;
}
const final = (audio, options) => run(audio, options).at(-1).name;
const voicing = (c) => [36 + c.root, ...c.quality.tones.map((t) => 48 + c.root + t)];

test('every chord type on every root', () => {
  const wrong = CHORDS.map((c) => [chordName(c, SHARPS), final(synth(voicing(c), 1))]).filter(([a, b]) => a !== b);
  assert.deepEqual(wrong, []);
});

test('guitar voicings as strummed', () => {
  const open = [40, 45, 50, 55, 59, 64];
  const wrong = CHORDS.filter((c) => ['maj', 'min', '7', 'm7', 'maj7'].includes(c.quality.id)).map((c) => {
    const notes = guitarVoicing(c).flatMap((f, s) => (f >= 0 ? [open[s] + f] : []));
    return [chordName(c, SHARPS), final(synth(notes, 1, { rolloff: 0.7 }))];
  }).filter(([a, b]) => a !== b);
  assert.deepEqual(wrong, []);
});

test('detuned and noisy triads', () => {
  const wrong = [];
  for (const c of CHORDS.filter((x) => x.quality.basic)) {
    for (const o of [{ cents: 35 }, { cents: -35 }, { noise: 0.1 }]) {
      const got = final(synth(voicing(c), 1.5, o));
      if (got !== chordName(c, SHARPS)) wrong.push([chordName(c, SHARPS), got, o]);
    }
  }
  assert.deepEqual(wrong, []);
});

test('inversions show the bass note', () => {
  assert.equal(final(synth([40, 55, 60, 64], 1.5)), 'C/E');
  assert.equal(final(synth([42, 57, 62, 66], 1.5)), 'D/F♯');
});

test('silence, noise and single notes are not chords', () => {
  assert.equal(final(new Float32Array(RATE)), 'N');
  assert.ok(run(synth([], 2, { noise: 0.1 })).every((f) => f.name === 'N'));
  for (const n of [40, 48, 57, 64, 72]) assert.equal(final(synth([n], 1)), 'N', `note ${n}`);
});

test('single notes are named, noise and silence are not', () => {
  for (const n of [40, 48, 57, 64, 72]) assert.equal(run(synth([n], 1)).at(-1).note, n % 12, `note ${n}`);
  assert.ok(run(synth([], 2, { noise: 0.1 })).every((f) => f.note === null));
  assert.equal(run(new Float32Array(RATE)).at(-1).note, null);
  const after = run(concat(synth([45, 57, 60, 64], 2), synth([62], 1.5)));
  assert.ok(after.every((f) => f.chord === null || f.note === null));
  assert.deepEqual([after.at(-1).chord, after.at(-1).note], [null, 2]);
});

test('follows a progression promptly, without flicker', () => {
  const seq = [[36, 48, 52, 55], [43, 47, 50, 55], [45, 48, 52, 57], [41, 48, 53, 57]];
  const frames = run(concat(...seq.map((n) => synth(n, 2, { noise: 0.01 }))));
  const changes = frames.filter((f, i) => i === 0 ? f.name !== 'N' : f.name !== frames[i - 1].name);
  console.log('changes:', changes.map((c) => `${c.name}@${c.t.toFixed(2)}`).join(' '));
  assert.deepEqual(changes.map((c) => c.name), ['C', 'G', 'Am', 'F']);
  changes.forEach((c, i) => assert.ok(c.t - i * 2 < 0.5, `${c.name} took ${c.t - i * 2}s`));
});

test('the next bass note does not rename the chord that is ending', () => {
  const seq = [[45, 57, 60, 64], [41, 53, 57, 60, 64], [36, 48, 52, 55], [40, 55, 59, 62, 64]];
  const names = run(concat(...seq.map((n) => synth(n, 2.5)))).map((f) => f.name);
  assert.deepEqual(names.filter((n, i) => n !== 'N' && n !== names[i - 1]), ['Am', 'Fmaj7', 'C', 'Em7']);
});

test('basic vocabulary only gives major and minor', () => {
  assert.equal(final(synth([43, 55, 59, 62, 65], 1), { vocabulary: 'basic' }), 'G');
});

test('familiar guitar shapes', () => {
  const shape = (root, id) => guitarVoicing(CHORDS.find((c) => c.root === root && c.quality.id === id)).map((f) => (f < 0 ? 'x' : f)).join('');
  const got = { C: shape(0, 'maj'), D: shape(2, 'maj'), E: shape(4, 'maj'), G: shape(7, 'maj'), A: shape(9, 'maj'), Am: shape(9, 'min'), Em: shape(4, 'min'), Dm: shape(2, 'min'), F: shape(5, 'maj'), E7: shape(4, '7') };
  assert.deepEqual(got, { C: 'x32010', D: 'xx0232', E: '022100', G: '320003', A: 'x02220', Am: 'x02210', Em: '022000', Dm: 'xx0231', F: '133211', E7: '020100' });
  for (const c of CHORDS) assert.ok(guitarVoicing(c), `${chordName(c, SHARPS)} has a shape`);
  assert.equal(QUALITIES.length * 12, CHORDS.length);
});
