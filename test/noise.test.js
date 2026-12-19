import test from 'node:test';
import assert from 'node:assert/strict';
import { ChordDetector, FFT_SIZE } from '../src/detector.js';
import { SHARPS, chordName } from '../src/theory.js';
import { RATE, synth } from './synth.js';

const HOP = RATE / 20;

/** Room noise: hiss plus the stronger low-frequency rumble of fans and traffic. */
function room(seconds, level, { hum = 0 } = {}) {
  const out = synth([], seconds, { noise: level });
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    low = 0.99 * low + out[i];
    out[i] = 0.5 * out[i] + 0.3 * low;
    for (const h of [1, 2, 3, 5]) out[i] += (hum / h) * Math.sin((2 * Math.PI * 50 * h * i) / RATE);
  }
  return out;
}

function run(audio) {
  const detector = new ChordDetector(RATE);
  const frames = [];
  for (let end = FFT_SIZE; end <= audio.length; end += HOP) {
    const r = detector.process(audio.subarray(end - FFT_SIZE, end), 0.05);
    frames.push({ ...r, t: end / RATE, name: r.chord ? chordName(r.chord, SHARPS, r.bass) : 'N', bar: Math.max(...r.chroma) * (r.presence ?? 1) });
  }
  return frames;
}
const jumping = (frames) => frames.filter((f) => f.bar > 0.1).length / frames.length;

test('bars stay down in a noisy room', () => {
  const shares = [0.002, 0.01, 0.05].map((level) => jumping(run(room(10, level))));
  console.log('frames with bars up, room noise:', shares.map((s) => `${(s * 100).toFixed(1)}%`).join(' '));
  shares.forEach((s) => assert.ok(s < 0.01, `${s}`));
});

test('steady hum is learned and ignored', () => {
  const share = jumping(run(room(14, 0.002, { hum: 0.0015 })).filter((f) => f.t > 7));
  console.log('frames with bars up, hum:', `${(share * 100).toFixed(1)}%`);
  assert.ok(share < 0.01);
});

test('quiet music is still heard over the noise', () => {
  for (const gain of [0.003, 0.01, 0.05]) {
    const audio = room(10, 0.002, { hum: 0.001 });
    synth([45, 57, 60, 64], 2, { gain }).forEach((x, i) => { audio[i + 8 * RATE] += x; });
    const at = run(audio).filter((f) => f.t > 8.6 && f.t < 9.6);
    assert.ok(at.every((f) => f.name === 'Am' && f.bar > 0.4), `gain ${gain}: ${at.map((f) => `${f.name} ${f.bar.toFixed(2)}`)}`);
  }
});

test('a long loud chord is not mistaken for hum', () => {
  assert.equal(run(synth([48, 52, 55], 15, { decay: 1000, gain: 0.03 })).at(-1).name, 'C');
});
