// Minimal static server for local use; any static host can replace it. Browsers only allow microphone access on localhost or HTTPS.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const FILES = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/src/app.js': ['src/app.js', 'text/javascript'],
  '/src/detector.js': ['src/detector.js', 'text/javascript'],
  '/src/theory.js': ['src/theory.js', 'text/javascript'],
  '/sw.js': ['sw.js', 'text/javascript'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icons/icon-180.png': ['icons/icon-180.png', 'image/png'],
  '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
  '/icons/icon-512.png': ['icons/icon-512.png', 'image/png'],
};
const port = Number(process.env.PORT) || 5173;

createServer(async (req, res) => {
  const file = FILES[req.url.split('?')[0]];
  if (!file) return res.writeHead(404).end('Not found');
  try {
    const body = await readFile(new URL(file[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': file[1].startsWith('text/') ? `${file[1]}; charset=utf-8` : file[1], 'Cache-Control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(500).end('Could not read file');
  }
}).listen(port, '127.0.0.1', () => console.log(`Chord finder: http://localhost:${port}`));
