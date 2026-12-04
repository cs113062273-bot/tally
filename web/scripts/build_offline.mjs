import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const assets = readdirSync('dist/assets').map(file => `assets/${file}`);
const entry = /src="\.\/(assets\/[^"/]+\.js)"/.exec(readFileSync('dist/index.html', 'utf8'))?.[1];
if (!entry) throw new Error('Offline app entry is missing');
const samples = readdirSync('dist/samples').filter(file => file === 'samples.json' || /^training-.*\.(mp4|webp|json)$/.test(file));
const files = ['index.html', 'favicon.svg', ...assets, ...samples.map(file => `samples/${file}`)];
const worker = readFileSync('offline-worker.js', 'utf8');
writeFileSync('dist/offline.js', `const BUILD = ${JSON.stringify(entry)};\nconst FILES = ${JSON.stringify(files)};\n${worker}`);
