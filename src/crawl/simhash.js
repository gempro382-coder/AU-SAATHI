// 64-bit SimHash over word 3-shingles, kept as two unsigned 32-bit halves so
// comparing a few thousand pages pairwise stays in plain integer arithmetic.
import { createHash } from 'node:crypto';

export function simhash(text) {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}%₹.]+/gu, ' ').split(' ').filter(Boolean);
  const acc = new Int32Array(64);
  const n = Math.max(1, words.length - 2);
  for (let i = 0; i < n; i++) {
    const h = createHash('md5').update(words.slice(i, i + 3).join(' ')).digest();
    for (let bit = 0; bit < 64; bit++) acc[bit] += (h[bit >> 3] >> (bit & 7)) & 1 ? 1 : -1;
  }
  let hi = 0, lo = 0;
  for (let bit = 0; bit < 32; bit++) if (acc[bit] > 0) lo |= 1 << bit;
  for (let bit = 32; bit < 64; bit++) if (acc[bit] > 0) hi |= 1 << (bit - 32);
  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0');
}

const pop = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

export function parseSim(hex) { return [parseInt(hex.slice(0, 8), 16) | 0, parseInt(hex.slice(8), 16) | 0]; }
export function hamming(a, b) { return pop(a[0] ^ b[0]) + pop(a[1] ^ b[1]); }
