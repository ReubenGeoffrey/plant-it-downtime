const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
fs.mkdirSync(DIST, { recursive: true });

const FILES = [
  'asset-loader.js',
  'event-bridge.js',
  'supabase-client.js',
  'firebase-client.js',
  'app.js',
  'observability-dashboard.js'
];

let totalSrc = 0;
let totalMin = 0;

for (const file of FILES) {
  const srcPath = path.join(ROOT, file);
  const outName = file.replace(/\.js$/, '.min.js');
  const outPath = path.join(DIST, outName);
  const source = fs.readFileSync(srcPath, 'utf8');
  const result = esbuild.transformSync(source, {
    loader: 'js',
    minify: true,
    target: ['es2020'],
    legalComments: 'none'
  });
  fs.writeFileSync(outPath, result.code, 'utf8');
  const srcKB = source.length / 1024;
  const minKB = Buffer.byteLength(result.code, 'utf8') / 1024;
  totalSrc += source.length;
  totalMin += Buffer.byteLength(result.code, 'utf8');
  console.log(`Built dist/${outName}: ${srcKB.toFixed(1)} KB -> ${minKB.toFixed(1)} KB (-${Math.round((1 - minKB / srcKB) * 100)}%)`);
}

console.log(`Total JS: ${(totalSrc / 1024).toFixed(1)} KB -> ${(totalMin / 1024).toFixed(1)} KB (-${Math.round((1 - totalMin / totalSrc) * 100)}%)`);
