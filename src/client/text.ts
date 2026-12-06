// Port of numeral.cpp: sprite-sheet digits and letters.
// Reddit names can contain digits, '-' and '_', which the original letter
// sheets lack. Digits come from the numeral sheet (same 16x20 cells) and
// '-'/'_' are drawn as bars.

import { gfx } from './gfx.ts';
import type { Color, SpriteName } from './gfx.ts';

export const drawNumeral = (n: number, cx: number, cy: number, color: Color | null, alpha: number) =>
  gfx.drawSprite('numerals', cx, cy, 8, 10, color, alpha, (n * 20) / 256, 20 / 256);

export const drawNumeralBig = (n: number, cx: number, cy: number, color: Color | null, alpha: number) =>
  gfx.drawSprite('numeralsBig', cx, cy, 16, 20, color, alpha, (n * 40) / 512, 40 / 512);

const letterCell = (letter: string, big: boolean): [SpriteName, number, number] => {
  const ch = letter.toLowerCase();
  if (ch === '+') return [big ? 'yzplus_big' : 'yzplus', 2, big ? 128 : 64];
  if (ch >= 'a' && ch <= 'l') return [big ? 'abcdefghijkl_big' : 'abcdefghijkl', ch.charCodeAt(0) - 97, big ? 512 : 256];
  if (ch >= 'm' && ch <= 'x') return [big ? 'mnopqrstuvwx_big' : 'mnopqrstuvwx', ch.charCodeAt(0) - 109, big ? 512 : 256];
  if (ch === 'y' || ch === 'z') return [big ? 'yzplus_big' : 'yzplus', ch.charCodeAt(0) - 121, big ? 128 : 64];
  return [big ? 'abcdefghijkl_big' : 'abcdefghijkl', 0, big ? 512 : 256];
};

const drawGlyph = (ch: string, cx: number, cy: number, color: Color | null, alpha: number, big: boolean) => {
  const k = big ? 2 : 1;
  if (ch >= '0' && ch <= '9') {
    (big ? drawNumeralBig : drawNumeral)(ch.charCodeAt(0) - 48, cx, cy, color, alpha);
    return;
  }
  if (ch === '-' || ch === '_') {
    const y = ch === '-' ? cy : cy + 6 * k;
    gfx.fillRect(cx - 3 * k, y - k, 6 * k, 2 * k, color ?? { r: 1, g: 1, b: 1, a: 1 }, alpha);
    return;
  }
  const [sheet, idx, h] = letterCell(ch, big);
  gfx.drawSprite(sheet, cx, cy, 8 * k, 10 * k, color, alpha, (idx * 20 * k) / h, (20 * k) / h);
};

export const drawLetter = (ch: string, cx: number, cy: number, color: Color | null, alpha: number) =>
  drawGlyph(ch, cx, cy, color, alpha, false);
export const drawLetterBig = (ch: string, cx: number, cy: number, color: Color | null, alpha: number) =>
  drawGlyph(ch, cx, cy, color, alpha, true);

const numDigitsOf = (n: number) => (n > 0 ? Math.floor(Math.log10(n)) + 1 : 1);
const digitAt = (n: number, i: number) => Math.trunc(n / Math.pow(10, i)) % 10;

/** score shown on a cleared tile: up to 9 digits in a 3x3 block */
export const drawScorePip = (score: number, cx: number, cy: number, color: Color, alpha: number) => {
  const numDigits = Math.min(9, numDigitsOf(score));
  const rowSep = 2;
  const colSep = 3;
  const ox = [6 + colSep, 0, -(6 + colSep), 6 + colSep, 0, -(6 + colSep), 6 + colSep, 0, -(6 + colSep)];
  const oy = [10 + rowSep, 10 + rowSep, 10 + rowSep, 0, 0, 0, -(10 + rowSep), -(10 + rowSep), -(10 + rowSep)];
  let xSum = 0;
  let ySum = 0;
  for (let i = 0; i < numDigits; i++) {
    xSum += ox[i]!;
    ySum += oy[i]!;
  }
  let cX = Math.trunc(xSum / numDigits);
  let cY = Math.trunc(ySum / numDigits);
  if (numDigits > 3) {
    cX = 0;
    cY = numDigits < 7 ? Math.trunc((10 + rowSep) / 2) : 0;
  }
  for (let i = 0; i < numDigits; i++) {
    drawNumeral(digitAt(score, i), cx - cX + ox[i]!, cy - cY + oy[i]!, color, alpha);
  }
  if (numDigits > 3) drawNumeral(10, cx - cX + ox[3]! + 3 + colSep, cy - cY + oy[3]! + 1, color, alpha);
  if (numDigits > 6) drawNumeral(10, cx - cX + ox[6]! + 3 + colSep, cy - cY + oy[6]! + 1, color, alpha);
};

/** right/bottom aligned score with thousands commas */
export const drawScore = (score: number, rightX: number, bottomY: number, color: Color, alpha: number) => {
  const numDigits = numDigitsOf(score);
  const rowSep = 2;
  const colSep = 3;
  const startCX = Math.trunc(rightX) - 3;
  let cX = startCX;
  let cY = Math.trunc(bottomY) - 5;
  for (let i = 0; i < numDigits; i++) {
    if (i % 3 === 0 && i !== 0 && i % 12 !== 0) cX -= colSep - 1;
    drawNumeral(digitAt(score, i), cX, cY, color, alpha);
    if (i % 3 === 0 && i !== 0) drawNumeral(10, cX + 3 + colSep, cY + 1, color, alpha);
    if ((i + 1) % 12 !== 0) cX -= 6 + colSep;
    else {
      cX = startCX;
      cY -= 10 + rowSep;
    }
  }
};

export const drawScoreBig = (score: number, rightX: number, bottomY: number, color: Color, alpha: number) => {
  const numDigits = numDigitsOf(score);
  const rowSep = 4;
  const colSep = 6;
  const startCX = Math.trunc(rightX) - 6;
  let cX = startCX;
  let cY = Math.trunc(bottomY) - 10;
  for (let i = 0; i < numDigits; i++) {
    if (i % 3 === 0 && i !== 0 && i % 6 !== 0) cX -= colSep - 2;
    drawNumeralBig(digitAt(score, i), cX, cY, color, alpha);
    if (i % 3 === 0 && i !== 0) drawNumeralBig(10, cX + 6 + colSep, cY + 2, color, alpha);
    if ((i + 1) % 6 !== 0) cX -= 12 + colSep;
    else {
      cX = startCX;
      cY -= 20 + rowSep;
    }
  }
};

type NumeralFn = (n: number, cx: number, cy: number, color: Color | null, alpha: number) => void;

const drawCounterWith = (
  colSep: number,
  numeralWidth: number,
  fn: NumeralFn,
  count: number,
  cx: number,
  cy: number,
  color: Color,
  alpha: number
) => {
  const numDigits = Math.min(2, numDigitsOf(count));
  const radius = Math.trunc(numeralWidth / 2);
  const ox = [radius, -(radius + colSep)];
  let xSum = 0;
  for (let i = 0; i < numDigits; i++) xSum += ox[i]!;
  const cX = Math.trunc(xSum / numDigits);
  for (let i = 0; i < numDigits; i++) fn(digitAt(count, i), cx - cX + ox[i]!, cy, color, alpha);
};

export type CounterFn = (count: number, cx: number, cy: number, color: Color, alpha: number) => void;

export const drawCounter: CounterFn = (count, cx, cy, color, alpha) =>
  drawCounterWith(3, 6, drawNumeral, count, cx, cy, color, alpha);
export const drawCounterBig: CounterFn = (count, cx, cy, color, alpha) =>
  drawCounterWith(6, 12, drawNumeralBig, count, cx, cy, color, alpha);

export type Align = 'left' | 'center' | 'right';

const drawStringWith = (
  colSep: number,
  letterW: number,
  big: boolean,
  str: string,
  align: Align,
  x: number,
  y: number,
  color: Color | null,
  alpha: number
) => {
  const n = str.length;
  const stringW = n * letterW + (n - 1) * colSep;
  let startXC = Math.trunc(x);
  if (align === 'center') startXC -= Math.trunc(stringW / 2);
  else if (align === 'right') startXC -= stringW;
  startXC += Math.trunc(letterW / 2);
  let cur = startXC;
  for (const ch of str) {
    if (ch !== ' ') drawGlyph(ch, cur, y, color, alpha, big);
    cur += colSep + letterW;
  }
};

export const drawString = (str: string, align: Align, x: number, y: number, color: Color | null, alpha: number) =>
  drawStringWith(3, 6, false, str, align, x, y, color, alpha);
export const drawStringBig = (str: string, align: Align, x: number, y: number, color: Color | null, alpha: number) =>
  drawStringWith(6, 12, true, str, align, x, y, color, alpha);
