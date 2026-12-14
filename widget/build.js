// Builds the embeddable widget: one minified, dependency-free IIFE.
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'dist'), { recursive: true });
await build({ entryPoints: [join(here, 'src/saathi.js')], outfile: join(here, 'dist/saathi.js'), bundle: true, minify: true, format: 'iife', target: ['es2019'], legalComments: 'none' });
const out = readFileSync(join(here, 'dist/saathi.js'));
console.log(`widget/dist/saathi.js  ${(out.length / 1024).toFixed(1)} KB raw, ${(gzipSync(out).length / 1024).toFixed(1)} KB gzip`);
