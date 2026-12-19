import { ChordDetector, FFT_SIZE } from './detector.js';
import { FLATS, SHARPS, chordName, guitarVoicing } from './theory.js';

const $ = (id) => document.getElementById(id);
const FRAME_MS = 50;
// Evidence needed to change chord: for chords heard, and for chords suggested for a melody.
const RESPONSES = {
  fast: { steadiness: 0.02, patience: 0.01 },
  balanced: { steadiness: 0.05, patience: 0.03 },
  steady: { steadiness: 0.12, patience: 0.08 },
};

let names = SHARPS;
let context, analyser, detector, source, stream, timer;
let lastFrame = 0;
let startedAt = 0;
let session = 0; // increases whenever the source changes, so stale async work can bail out
let shown = null; // { chord, bass, how, ... }; how: 'heard' together, 'spelled' note by note, or 'suggested' for a melody
let singleNote = null; // pitch class of a lone note, when no chord is sounding
let melodyKey = null; // { root, mode } guessed from the melody
let history = []; // { chord, bass, start, end }
let fileUrl = null;
let fileSource = null;
const samples = new Float32Array(FFT_SIZE);

// Neighbours on the circle of fifths get neighbouring colours.
const hue = (root) => ((root * 7) % 12) * 30;

// ---------- Audio sources ----------

function say(text, isError = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', isError);
}

function prepareAudio() {
  if (!context) {
    context = new AudioContext();
    analyser = new AnalyserNode(context, { fftSize: FFT_SIZE });
    detector = new ChordDetector(context.sampleRate, {
      vocabulary: $('vocabulary').value, harmonize: $('mode').value === 'melody', ...RESPONSES[$('response').value],
    });
  }
  return context.resume();
}

function stop() {
  session++;
  clearInterval(timer);
  source?.disconnect();
  stream?.getTracks().forEach((t) => t.stop());
  source = stream = null;
  $('player').pause();
  $('player').hidden = true;
  $('stop').hidden = true;
  $('level').firstElementChild.style.transform = '';
  closeSegment();
  singleNote = null;
  renderChord();
  say('');
}

function start(node, message) {
  source = node;
  source.connect(analyser);
  detector.reset();
  if (!history.length) startedAt = performance.now();
  lastFrame = performance.now();
  timer = setInterval(frame, FRAME_MS);
  $('stop').hidden = false;
  say(message);
}

async function listen(kind) {
  stop();
  const mine = session;
  // Voice processing removes sustained music, so it has to be off.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  try {
    const ready = prepareAudio();
    say(kind === 'mic' ? 'Waiting for microphone permission…' : 'Pick a tab and turn on “Share tab audio”.');
    const media = kind === 'mic'
      ? await navigator.mediaDevices.getUserMedia({ audio })
      : await navigator.mediaDevices.getDisplayMedia({ video: true, audio });
    await ready;
    if (mine !== session) return media.getTracks().forEach((t) => t.stop());
    const [track] = media.getAudioTracks();
    if (!track) {
      media.getTracks().forEach((t) => t.stop());
      return say('That share has no sound. Choose a browser tab and turn on “Share tab audio”.', true);
    }
    stream = media;
    track.addEventListener('ended', () => {
      if (mine !== session) return;
      stop();
      say('The audio source was disconnected.', true);
    });
    start(context.createMediaStreamSource(new MediaStream([track])),
      kind === 'mic' ? `Listening: ${track.label || 'microphone'}` : 'Listening to the shared tab.');
  } catch (error) {
    if (mine !== session) return;
    const reasons = {
      NotAllowedError: kind === 'mic'
        ? 'Microphone access is blocked. Allow it in the browser’s site settings, then try again.'
        : 'Sharing was cancelled.',
      NotFoundError: 'No microphone found. Connect one and try again.',
      NotReadableError: 'Another app is using that audio device, or the system is blocking it.',
    };
    say(reasons[error.name] ?? `Could not start listening: ${error.message}`, true);
  }
}

async function openFile(file) {
  stop();
  const mine = session;
  const player = $('player');
  await prepareAudio();
  if (mine !== session) return;
  if (!fileSource) {
    fileSource = context.createMediaElementSource(player);
    fileSource.connect(context.destination);
  }
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  player.src = fileUrl;
  player.hidden = false;
  try {
    await player.play();
    if (mine === session) start(fileSource, file.name);
  } catch {
    if (mine !== session) return;
    player.hidden = true;
    say(`This browser cannot play ${file.name}. Try an MP3, M4A or WAV file.`, true);
  }
}

// ---------- Analysis loop ----------

function frame() {
  const now = performance.now();
  analyser.getFloatTimeDomainData(samples);
  const result = detector.process(samples, (now - lastFrame) / 1000);
  lastFrame = now;

  const { melody } = result;
  const chord = result.chord ?? melody.chord;
  const bass = result.chord ? result.bass : chord?.root;
  const how = result.chord ? 'heard' : melody.spelled ? 'spelled' : 'suggested';
  // While one note blends into the next neither is certain, so keep showing the last one.
  const note = result.chord ? null : melody.latest ?? result.note ?? (result.silent ? null : singleNote);
  const changed = note !== singleNote || (shown && how !== shown.how);
  singleNote = note;
  melodyKey = melody.key;
  if (chord !== (shown?.chord ?? null)) {
    lastMatches = 0; // refresh the alternatives together with the chord
    closeSegment();
    if (chord) {
      shown = { chord, bass, how, start: (now - startedAt) / 1000, end: null };
      history.push(shown);
    }
    renderChord();
    renderTimeline();
  } else if (shown && bass !== shown.bass) {
    shown.bass = bass;
    renderChord();
    renderTimeline();
  } else if (changed) {
    if (shown) shown.how = how;
    renderChord();
    renderTimeline();
  }
  renderLive({ ...result, chord });
}

function closeSegment() {
  if (!shown) return;
  shown.end = (performance.now() - startedAt) / 1000;
  shown = null;
  renderTimeline();
}

// ---------- Rendering ----------

const noteCells = Array.from({ length: 12 }, () => {
  const cell = document.createElement('div');
  cell.className = 'note';
  cell.innerHTML = '<b><i></i></b><span></span>';
  $('notes').append(cell);
  return cell;
});

function renderNames() {
  noteCells.forEach((cell, i) => { cell.lastElementChild.textContent = names[i]; });
}

/** The last chord stays on screen, dimmed, after it stops so there is time to read it. */
const intro = $('detail').textContent;
let displayed = null;
function renderChord() {
  if (shown) displayed = shown;
  document.body.classList.toggle('past', Boolean(displayed && !shown));
  $('detail').classList.toggle('single', singleNote !== null);
  $('shapes').classList.toggle('empty', !displayed);
  if (!displayed) {
    drawGuitar(null);
    drawPiano(null);
    $('detail').textContent = singleNote === null ? intro : `Note: ${names[singleNote]}`;
    noteCells.forEach((cell, i) => cell.classList.toggle('in', i === singleNote));
    return;
  }
  const { chord, bass } = displayed;
  const name = chordName(chord, names, bass);
  document.documentElement.style.setProperty('--hue', hue(chord.root));
  $('chord').textContent = name;
  $('chord').className = name.length > 4 ? 'chord long' : 'chord';
  const meaning = `${names[chord.root]} ${chord.quality.label}: ${chord.tones.map((t) => names[t]).join(' – ')}`;
  $('detail').textContent = singleNote === null ? meaning : `Note: ${names[singleNote]}`;
  if (shown && singleNote !== null) {
    const why = document.createElement('small');
    why.textContent = shown.how === 'spelled' || !melodyKey
      ? `Your notes make ${meaning}`
      : `${meaning}. Suits the melody, probably in ${names[melodyKey.root]} ${melodyKey.mode}`;
    $('detail').append(why);
  }
  noteCells.forEach((cell, i) => cell.classList.toggle('in', shown ? chord.tones.includes(i) : i === singleNote));
  drawGuitar(chord, name);
  drawPiano(chord, name);
}

let lastMatches = 0;
function renderLive({ chroma, presence, level, ranked, silent, chord }) {
  noteCells.forEach((cell, i) => {
    cell.firstElementChild.firstElementChild.style.transform = `scaleY(${Math.min(1, chroma[i]) * presence})`;
  });
  const db = 20 * Math.log10(level + 1e-6);
  $('level').firstElementChild.style.transform = `scaleX(${Math.max(0, Math.min(1, (db + 65) / 60))})`;

  // Slower than the bars: names that swap 20 times a second cannot be read.
  if (silent || !chord || performance.now() - lastMatches < 250) return;
  lastMatches = performance.now();
  $('matches').replaceChildren(...ranked.filter((r) => r.chord !== chord).slice(0, 4).map((r) => {
    const el = document.createElement('div');
    el.className = 'match';
    el.textContent = chordName(r.chord, names);
    el.style.setProperty('--hue', hue(r.chord.root));
    const bar = document.createElement('i');
    bar.style.setProperty('--fit', `${Math.round(r.score * 100)}%`);
    el.append(bar);
    return el;
  }));
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function renderTimeline() {
  const list = $('timeline');
  $('copy').disabled = $('clear').disabled = !history.length;
  if (!history.length) {
    list.innerHTML = '<li class="hint">Chords are collected here in the order they are played.</li>';
    return;
  }
  const atEnd = list.scrollLeft + list.clientWidth >= list.scrollWidth - 80;
  list.replaceChildren(...history.slice(-200).map((h) => {
    const li = document.createElement('li');
    li.textContent = chordName(h.chord, names, h.bass);
    li.style.setProperty('--hue', hue(h.chord.root));
    if (h.end !== null) li.style.minWidth = `${Math.min(220, 58 + (h.end - h.start) * 16)}px`;
    const time = document.createElement('small');
    time.textContent = clock(h.start) + (h.how === 'suggested' ? ' suggested' : '');
    li.append(time);
    return li;
  }));
  if (atEnd) list.scrollLeft = list.scrollWidth;
}

function drawGuitar(chord, name) {
  const frets = chord && guitarVoicing(chord);
  const pressed = frets ? frets.filter((f) => f > 0) : [];
  const base = pressed.length && Math.max(...pressed) > 4 ? Math.min(...pressed) : 1;
  const x = (s) => 35 + s * 26;
  const y = (f) => 34 + f * 38;
  let svg = '';
  for (let s = 0; s < 6; s++) svg += `<line x1="${x(s)}" y1="${y(0)}" x2="${x(s)}" y2="${y(4)}"/>`;
  for (let f = 0; f <= 4; f++) {
    svg += `<line x1="${x(0)}" y1="${y(f)}" x2="${x(5)}" y2="${y(f)}" stroke-width="${f === 0 && base === 1 ? 5 : 1}"/>`;
  }
  if (base > 1) svg += `<text x="14" y="${y(0.5) + 5}">${base}</text>`;
  frets?.forEach((f, s) => {
    svg += f > 0
      ? `<circle class="on" cx="${x(s)}" cy="${y(f - base + 0.5)}" r="10"/>`
      : `<text x="${x(s)}" y="22">${f < 0 ? '×' : '○'}</text>`;
  });
  $('guitar').innerHTML = svg;
  $('guitar').setAttribute('aria-label', chord
    ? `Guitar shape for ${name.split('/')[0]}, low to high: ${frets.map((f) => (f < 0 ? 'muted' : f)).join(', ')}` : 'Guitar shape');
}

function drawPiano(chord, name) {
  // Two octaves, so every chord can be drawn upwards from its root.
  const keys = new Set(chord ? chord.quality.tones.map((t) => chord.root + t) : []);
  const whites = [0, 2, 4, 5, 7, 9, 11];
  let white = '', black = '';
  for (let k = 0; k < 24; k++) {
    const on = keys.has(k) ? ' on' : '';
    const index = whites.indexOf(k % 12);
    const octave = Math.floor(k / 12) * 7;
    if (index >= 0) white += `<rect class="white${on}" x="${(octave + index) * 20}" y="0" width="20" height="104" rx="2"/>`;
    else black += `<rect class="black${on}" x="${(octave + whites.indexOf((k % 12) - 1) + 1) * 20 - 6}" y="0" width="12" height="64" rx="2"/>`;
  }
  $('piano').innerHTML = white + black;
  $('piano').setAttribute('aria-label', chord ? `Piano keys for ${name.split('/')[0]}: ${chord.tones.map((t) => names[t]).join(', ')}` : 'Piano keys');
}

// ---------- Controls ----------

$('mic').onclick = () => listen('mic');
$('tab').onclick = () => listen('tab');
$('tab').hidden = !navigator.mediaDevices?.getDisplayMedia;
$('pick').onclick = () => $('file').click();
$('file').onchange = () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (file) openFile(file);
};
$('stop').onclick = stop;
$('mode').onchange = () => detector?.setHarmonize($('mode').value === 'melody');
$('vocabulary').onchange = () => detector?.setVocabulary($('vocabulary').value);
$('response').onchange = () => { if (detector) Object.assign(detector, RESPONSES[$('response').value]); };
$('names').onchange = () => {
  names = $('names').value === 'flats' ? FLATS : SHARPS;
  renderNames();
  renderChord();
  renderTimeline();
};
$('copy').onclick = async () => {
  const text = history.map((h) => chordName(h.chord, names, h.bass)).join('  ');
  try {
    await navigator.clipboard.writeText(text);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
  } catch {
    say('The browser blocked copying to the clipboard.', true);
  }
};
$('clear').onclick = () => {
  history = [];
  startedAt = performance.now();
  if (shown) {
    shown = { ...shown, start: 0 };
    history.push(shown);
  }
  renderTimeline();
};

if (!navigator.mediaDevices) {
  $('mic').disabled = true;
  say('The microphone needs a secure page: open this app at http://localhost or over HTTPS.', true);
}
renderNames();
renderChord();
renderTimeline();

// Offline copy; the app works without it, so a failure is only logged.
navigator.serviceWorker?.register('sw.js').catch((error) => console.warn('Offline copy unavailable:', error));
