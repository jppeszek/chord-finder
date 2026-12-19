export const RATE = 48000;

/** Plucked-string-like notes. `notes` are MIDI numbers. */
export function synth(notes, seconds, { cents = 0, noise = 0, decay = 1.2, rolloff = 0.55, gain = 0.1 } = {}) {
  const out = new Float32Array(Math.round(seconds * RATE));
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  notes.forEach((note, n) => {
    const f = 440 * 2 ** ((note - 69 + cents / 100) / 12);
    for (let h = 1; h <= 10 && f * h < 8000; h++) {
      const amp = gain * rolloff ** (h - 1);
      const phase = n * 1.7 + h * 0.9;
      for (let i = 0; i < out.length; i++) {
        const t = i / RATE;
        out[i] += amp * Math.exp((-t * h ** 0.5) / decay) * Math.sin(2 * Math.PI * f * h * t + phase);
      }
    }
  });
  if (noise) for (let i = 0; i < out.length; i++) out[i] += noise * random();
  return out;
}

export function concat(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** One note after another, `gap` seconds apart; null is a rest. Followed by a second of silence. */
export function melody(notes, gap) {
  const step = Math.round(gap * RATE);
  const fade = 480;
  return concat(...notes.map((note) => {
    const part = note === null ? new Float32Array(step) : synth([note], gap);
    for (let i = 0; i < fade; i++) part[part.length - 1 - i] *= i / fade;
    return part;
  }), new Float32Array(RATE));
}
