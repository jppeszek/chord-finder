# Chord Finder

Listens to music and shows the chord being played, in real time. Everything runs in the browser; no audio leaves your computer.

    npm start      # then open http://localhost:5173
    npm test

Needs Node.js, with nothing to install. Browsers only allow the microphone on `localhost` or HTTPS, so opening `index.html` directly will not work.

It also works for notes played one at a time. If they spell a chord (C, E, G) it names it; otherwise it suggests a chord that suits the melody and its likely key. These are marked "suggested", since a melody can usually be harmonised in more than one way. Set **Mode** to "Chords only" to turn this off and name only chords whose notes sound together.

## Publishing

There is no build step and no backend: upload this folder to any static host (GitHub Pages, Cloudflare Pages, Netlify). It also works from a subfolder. HTTPS is required for the microphone, offline use and installing.

To install on a phone, open the published address, then:

- iPhone: Share > Add to Home Screen
- Android: Chrome menu > Add to Home screen / Install app

It works offline after the first visit. If you add a file, list it in `sw.js` (offline copy) and `server.js` (local server).

## Code

- `src/detector.js`: audio samples to chord (spectrum, notes, 12 pitch classes, template matching, smoothing)
- `src/theory.js`: chord types, names and guitar shapes. Add a chord type to `QUALITIES` to have it detected.
- `src/app.js`: audio sources and display

## License

[MIT](LICENSE)
