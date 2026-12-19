// Chord vocabulary, naming and guitar voicings. No browser APIs here.

export const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

// `penalty` makes the detector prefer the simpler name unless the extra notes are really there.
export const QUALITIES = [
  { id: 'maj', suffix: '', label: 'major', tones: [0, 4, 7], penalty: 0, basic: true },
  { id: 'min', suffix: 'm', label: 'minor', tones: [0, 3, 7], penalty: 0, basic: true },
  { id: '7', suffix: '7', label: 'dominant seventh', tones: [0, 4, 7, 10], penalty: 0.02 },
  { id: 'maj7', suffix: 'maj7', label: 'major seventh', tones: [0, 4, 7, 11], penalty: 0.02 },
  { id: 'm7', suffix: 'm7', label: 'minor seventh', tones: [0, 3, 7, 10], penalty: 0.02 },
  { id: 'sus2', suffix: 'sus2', label: 'suspended second', tones: [0, 2, 7], penalty: 0.03 },
  { id: 'sus4', suffix: 'sus4', label: 'suspended fourth', tones: [0, 5, 7], penalty: 0.02 },
  { id: 'add9', suffix: 'add9', label: 'added ninth', tones: [0, 2, 4, 7], penalty: 0.04 },
  { id: 'dim', suffix: 'dim', label: 'diminished', tones: [0, 3, 6], penalty: 0.02 },
  { id: 'aug', suffix: 'aug', label: 'augmented', tones: [0, 4, 8], penalty: 0.03 },
  { id: 'm7b5', suffix: 'm7♭5', label: 'half-diminished', tones: [0, 3, 6, 10], penalty: 0.03 },
  { id: 'dim7', suffix: 'dim7', label: 'diminished seventh', tones: [0, 3, 6, 9], penalty: 0.03 },
  { id: '5', suffix: '5', label: 'power chord', tones: [0, 7], penalty: 0.03 },
];

export const CHORDS = QUALITIES.flatMap((quality) =>
  Array.from({ length: 12 }, (_, root) => ({
    id: `${root}:${quality.id}`,
    root,
    quality,
    tones: quality.tones.map((t) => (root + t) % 12),
  })));

export function chordName(chord, names, bass = null) {
  const slash = bass !== null && bass !== chord.root ? `/${names[bass]}` : '';
  return names[chord.root] + chord.quality.suffix + slash;
}

const STRINGS = [40, 45, 50, 55, 59, 64]; // standard tuning, low E to high E
const voicings = new Map();

/** Best playable root-position shape: six frets from low E, -1 = muted. */
export function guitarVoicing(chord) {
  if (!voicings.has(chord.id)) voicings.set(chord.id, searchVoicing(chord));
  return voicings.get(chord.id);
}

function searchVoicing(chord) {
  const tones = new Set(chord.tones);
  let best = null;
  let bestCost = Infinity;

  for (let base = 1; base <= 10; base++) {
    const visit = (string, frets) => {
      if (string === 6) {
        const cost = voicingCost(frets, chord);
        if (cost < bestCost) { bestCost = cost; best = frets; }
        return;
      }
      const started = frets.some((f) => f >= 0);
      // Only the low strings and the high E may be muted.
      if (!started || string === 5) visit(string + 1, [...frets, -1]);
      for (const fret of [0, base, base + 1, base + 2, base + 3]) {
        const pc = (STRINGS[string] + fret) % 12;
        if (started ? tones.has(pc) : pc === chord.root) visit(string + 1, [...frets, fret]);
      }
    };
    visit(0, []);
  }
  return best;
}

function voicingCost(frets, chord) {
  const sounding = frets.flatMap((f, s) => (f >= 0 ? [(STRINGS[s] + f) % 12] : []));
  if (sounding.length < (chord.tones.length === 2 ? 3 : 4)) return Infinity;
  if (chord.tones.some((t) => !sounding.includes(t))) return Infinity;

  const pressed = frets.filter((f) => f > 0);
  if (!pressed.length) return Infinity;
  const low = Math.min(...pressed);
  const span = Math.max(...pressed) - low;
  const atLow = pressed.filter((f) => f === low).length;
  const canBarre = atLow > 1 && !frets.slice(frets.indexOf(low)).includes(0);
  const fingers = canBarre ? 1 + pressed.length - atLow : pressed.length;
  if (fingers > 4) return Infinity;

  return fingers * 0.8 + span * 0.8 + low * 0.7 + (canBarre ? 1 : 0)
    + (6 - sounding.length) * 1 + (frets[5] < 0 ? 0.8 : 0)
    + (low > 4 && frets.includes(0) ? 3 : 0);
}
