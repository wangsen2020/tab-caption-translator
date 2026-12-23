import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { ensureIcons } from './generate-icons.mjs';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const ortDistDir = path.join(distDir, 'ort');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(ortDistDir, { recursive: true });

ensureIcons(path.join(root, 'assets', 'icons'));
ensureIcons(path.join(distDir, 'icons'));

// Bundle JS entrypoints cleanly with esbuild
await build({
  entryPoints: {
    background: path.join(root, 'src', 'background', 'background.js'),
    offscreen: path.join(root, 'src', 'offscreen', 'offscreen.js'),
    popup: path.join(root, 'src', 'popup', 'popup.js')
  },
  outdir: distDir,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome120'],
  sourcemap: false,
  minify: false,
  define: {
    'process.env.NODE_ENV': '"production"'
  }
});

// Content script must be classic IIFE for manifest content_scripts compatibility
await build({
  entryPoints: {
    'content-overlay': path.join(root, 'src', 'content', 'overlay.js')
  },
  outdir: distDir,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome120'],
  sourcemap: false,
  minify: false,
  define: {
    'process.env.NODE_ENV': '"production"'
  }
});

// Copy manifest, HTML/CSS, and AudioWorklet processor
const staticCopies = [
  ['manifest.json', 'manifest.json'],
  ['src/offscreen/offscreen.html', 'offscreen.html'],
  ['src/offscreen/audio-processor.js', 'audio-processor.js'],
  ['src/popup/popup.html', 'popup.html'],
  ['src/popup/popup.css', 'popup.css']
];
for (const [srcRel, dstRel] of staticCopies) {
  fs.copyFileSync(path.join(root, srcRel), path.join(distDir, dstRel));
}

// Copy _locales catalogs for Chrome Web Store localization
const localesSrc = path.join(root, '_locales');
if (fs.existsSync(localesSrc)) {
  fs.cpSync(localesSrc, path.join(distDir, '_locales'), { recursive: true });
}

// Copy Silero VAD v5 model (~2.3MB) locally for pre-ASR speech gating
const vadSrc = path.join(root, 'assets', 'vad', 'silero_vad_v5.onnx');
if (fs.existsSync(vadSrc)) {
  const vadDistDir = path.join(distDir, 'vad');
  fs.mkdirSync(vadDistDir, { recursive: true });
  fs.copyFileSync(vadSrc, path.join(vadDistDir, 'silero_vad_v5.onnx'));
}

// Copy all required ONNX Runtime Web WASM & JS factory files locally (MV3 CSP compliant)
const ortSources = [
  path.join(root, 'node_modules', 'onnxruntime-web', 'dist'),
  path.join(root, 'node_modules', '@huggingface', 'transformers', 'dist')
];

const copiedOrt = new Set();
for (const dir of ortSources) {
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir)) {
    if (/^ort-wasm-simd-threaded.*\.(?:wasm|mjs)$/i.test(name)) {
      if (!copiedOrt.has(name)) {
        fs.copyFileSync(path.join(dir, name), path.join(ortDistDir, name));
        copiedOrt.add(name);
      }
    }
  }
}

console.log(`Built extension into ${distDir} (${copiedOrt.size} ORT runtime files staged in dist/ort)`);
