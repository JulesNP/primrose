// Canvas 2D stand-in for the original OpenGL sprite drawing (spriteBank.cpp).
// The game logic draws in a fixed 320x480 coordinate space, as the original
// did. Sprites are white/grey glyphs with alpha, tinted by modulating with a
// color like glColor4f + GL_MODULATE did.

export const SCREEN_W = 320;
export const SCREEN_H = 480;

export type Color = { r: number; g: number; b: number; a: number };

export const rgb = (r: number, g: number, b: number, a = 1): Color => ({ r, g, b, a });
export const rgb255 = (r: number, g: number, b: number): Color => rgb(r / 255, g / 255, b / 255);

/** Color::linearSum: first * w + second * (1 - w) */
export const linearSum = (first: Color, second: Color, w: number): Color => ({
  r: first.r * w + second.r * (1 - w),
  g: first.g * w + second.g * (1 - w),
  b: first.b * w + second.b * (1 - w),
  a: first.a * w + second.a * (1 - w),
});

export const SPRITE_NAMES = [
  'gridLineTop',
  'gridLineBottom',
  'gridLineLeft',
  'gridLineRight',
  'plus',
  'piece',
  'pieceHalo',
  'pieceCenter',
  'pieceBrightHalo',
  'pieceBrightCenter',
  'numerals',
  'numeralsBig',
  'abcdefghijkl',
  'mnopqrstuvwx',
  'yzplus',
  'abcdefghijkl_big',
  'mnopqrstuvwx_big',
  'yzplus_big',
] as const;
export type SpriteName = (typeof SPRITE_NAMES)[number];

/** 'add' = glBlendFunc(GL_SRC_ALPHA, GL_ONE); 'normal' = GL_ONE_MINUS_SRC_ALPHA */
export type Blend = 'normal' | 'add';

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });

class Gfx {
  canvas!: HTMLCanvasElement;
  ctx!: CanvasRenderingContext2D;
  private images = new Map<SpriteName, HTMLImageElement>();
  private tinted = new Map<string, HTMLCanvasElement>();
  private scale = 1;
  private offX = 0;
  private offY = 0;
  blend: Blend = 'normal';
  /** when set, drawing calls are no-ops (catch-up ticks) */
  skipDraw = false;

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas not supported');
    this.ctx = ctx;
    await Promise.all(
      SPRITE_NAMES.map(async (n) => {
        this.images.set(n, await loadImage(`sprites/${n}.png`));
      })
    );
    this.resize();
  }

  /** Fits the 320x480 screen into the window, keeping the aspect ratio. */
  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    const fit = Math.min(w / SCREEN_W, h / SCREEN_H);
    this.scale = fit * dpr;
    this.offX = (this.canvas.width - SCREEN_W * this.scale) / 2;
    this.offY = (this.canvas.height - SCREEN_H * this.scale) / 2;
  }

  toScreen(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / rect.width;
    return {
      x: ((clientX - rect.left) * dpr - this.offX) / this.scale,
      y: ((clientY - rect.top) * dpr - this.offY) / this.scale,
    };
  }

  beginFrame(): void {
    if (this.skipDraw) return;
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#000';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(this.scale, 0, 0, this.scale, this.offX, this.offY);
    c.imageSmoothingEnabled = true;
    // the original screen is 320x480; nothing draws outside it
    c.beginPath();
    c.rect(0, 0, SCREEN_W, SCREEN_H);
    c.clip();
    this.blend = 'normal';
  }

  private tint(name: SpriteName, color: Color | null): CanvasImageSource {
    const img = this.images.get(name)!;
    if (!color) return img;
    const r = Math.round(color.r * 255);
    const g = Math.round(color.g * 255);
    const b = Math.round(color.b * 255);
    if (r === 255 && g === 255 && b === 255) return img;
    const key = `${name}|${r},${g},${b}`;
    let cv = this.tinted.get(key);
    if (!cv) {
      if (this.tinted.size > 4000) this.tinted.clear();
      cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      const c = cv.getContext('2d')!;
      c.drawImage(img, 0, 0);
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = `rgb(${r},${g},${b})`;
      c.fillRect(0, 0, cv.width, cv.height);
      c.globalCompositeOperation = 'destination-in';
      c.drawImage(img, 0, 0);
      this.tinted.set(key, cv);
    }
    return cv;
  }

  drawSprite(
    name: SpriteName,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: Color | null = null,
    alpha = 1,
    subOffset = 0,
    subExtent = 1
  ): void {
    if (alpha <= 0 || this.skipDraw) return;
    const img = this.images.get(name);
    if (!img) return;
    const c = this.ctx;
    c.globalAlpha = Math.min(1, alpha);
    c.globalCompositeOperation = this.blend === 'add' ? 'lighter' : 'source-over';
    const src = this.tint(name, color);
    const sy = subOffset * img.height;
    const sh = subExtent * img.height;
    c.drawImage(src, 0, sy, img.width, sh, cx - rx, cy - ry, rx * 2, ry * 2);
  }

  /** Panel::drawBase black overlay */
  fillBlack(alpha: number): void {
    if (alpha <= 0 || this.skipDraw) return;
    const c = this.ctx;
    c.globalAlpha = Math.min(1, alpha);
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#000';
    c.fillRect(0, 0, SCREEN_W, SCREEN_H);
  }

  /** small solid bar, used for '-' and '_' in names (no glyphs for them) */
  fillRect(x: number, y: number, w: number, h: number, color: Color, alpha: number): void {
    if (alpha <= 0 || this.skipDraw) return;
    const c = this.ctx;
    c.globalAlpha = Math.min(1, alpha);
    c.globalCompositeOperation = this.blend === 'add' ? 'lighter' : 'source-over';
    c.fillStyle = `rgb(${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)})`;
    c.fillRect(x, y, w, h);
  }
}

export const gfx = new Gfx();
