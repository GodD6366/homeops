/**
 * AWTRIX 2 点阵模拟引擎（32 × 8）。
 *
 * - 字体复刻 Adafruit GFX TomThumb（AWTRIX 2 固件使用的 3×5 字体，仅 ASCII 0x20-0x7E）
 * - 坐标与固件一致：draw text 光标为 (x + 1, y + 5) 基线
 * - 服务端（分时图位图编码）与客户端模拟器共用，不依赖浏览器或 Node API
 */

export const MATRIX_WIDTH = 32;
export const MATRIX_HEIGHT = 8;

export type Rgb = [number, number, number];

export type MatrixFrame = {
  pixels: Uint8ClampedArray;
  durationMs: number;
};

export type MatrixProgram = {
  frames: MatrixFrame[];
  loop: boolean;
  warnings: string[];
};

/** [advance, yOffset, width, rows(按位，高位在左)]，索引 = charCode - 0x20 */
type Glyph = [number, number, number, number[]];

const TOM_THUMB: Glyph[] = [
  [2,-5,1,[0]], [2,-5,1,[1,1,1,0,1]], [4,-5,3,[5,5]], [4,-5,3,[5,7,5,7,5]], [4,-5,3,[3,6,3,6,2]], [4,-5,3,[4,1,2,4,1]],
  [4,-5,3,[6,6,7,5,3]], [2,-5,1,[1,1]], [3,-5,2,[1,2,2,2,1]], [3,-5,2,[2,1,1,1,2]], [4,-5,3,[5,2,5]], [4,-4,3,[2,7,2]],
  [3,-2,2,[1,2]], [4,-3,3,[7]], [2,-1,1,[1]], [4,-5,3,[1,1,2,4,4]], [4,-5,3,[3,5,5,5,6]], [3,-5,2,[1,3,1,1,1]],
  [4,-5,3,[6,1,2,4,7]], [4,-5,3,[6,1,2,1,6]], [4,-5,3,[5,5,7,1,1]], [4,-5,3,[7,4,6,1,6]], [4,-5,3,[3,4,7,5,7]], [4,-5,3,[7,1,2,4,4]],
  [4,-5,3,[7,5,7,5,7]], [4,-5,3,[7,5,7,1,6]], [2,-4,1,[1,0,1]], [3,-4,2,[1,0,1,2]], [4,-5,3,[1,2,4,2,1]], [4,-4,3,[7,0,7]],
  [4,-5,3,[4,2,1,2,4]], [4,-5,3,[7,1,2,0,2]], [4,-5,3,[2,5,7,4,3]], [4,-5,3,[2,5,7,5,5]], [4,-5,3,[6,5,6,5,6]], [4,-5,3,[3,4,4,4,3]],
  [4,-5,3,[6,5,5,5,6]], [4,-5,3,[7,4,7,4,7]], [4,-5,3,[7,4,7,4,4]], [4,-5,3,[3,4,7,5,3]], [4,-5,3,[5,5,7,5,5]], [4,-5,3,[7,2,2,2,7]],
  [4,-5,3,[1,1,1,5,2]], [4,-5,3,[5,5,6,5,5]], [4,-5,3,[4,4,4,4,7]], [4,-5,3,[5,7,7,5,5]], [4,-5,3,[5,7,7,7,5]], [4,-5,3,[2,5,5,5,2]],
  [4,-5,3,[6,5,6,4,4]], [4,-5,3,[2,5,5,7,3]], [4,-5,3,[6,5,7,6,5]], [4,-5,3,[3,4,2,1,6]], [4,-5,3,[7,2,2,2,2]], [4,-5,3,[5,5,5,5,3]],
  [4,-5,3,[5,5,5,2,2]], [4,-5,3,[5,5,7,7,5]], [4,-5,3,[5,5,2,5,5]], [4,-5,3,[5,5,2,2,2]], [4,-5,3,[7,1,2,4,7]], [4,-5,3,[7,4,4,4,7]],
  [4,-4,3,[4,2,1]], [4,-5,3,[7,1,1,1,7]], [4,-5,3,[2,5]], [4,-1,3,[7]], [3,-5,2,[2,1]], [4,-4,3,[6,3,5,7]],
  [4,-5,3,[4,6,5,5,6]], [4,-4,3,[3,4,4,3]], [4,-5,3,[1,3,5,5,3]], [4,-4,3,[3,5,6,3]], [4,-5,3,[1,2,7,2,2]], [4,-4,3,[3,5,7,1,2]],
  [4,-5,3,[4,6,5,5,5]], [2,-5,1,[1,0,1,1,1]], [4,-5,3,[1,0,1,1,5,2]], [4,-5,3,[4,5,6,6,5]], [4,-5,3,[6,2,2,2,7]], [4,-4,3,[7,7,7,5]],
  [4,-4,3,[6,5,5,5]], [4,-4,3,[2,5,5,2]], [4,-4,3,[6,5,5,6,4]], [4,-4,3,[3,5,5,3,1]], [4,-4,3,[3,4,4,4]], [4,-4,3,[3,6,3,6]],
  [4,-5,3,[2,7,2,2,3]], [4,-4,3,[5,5,5,3]], [4,-4,3,[5,5,7,2]], [4,-4,3,[5,7,7,7]], [4,-4,3,[5,2,2,5]], [4,-4,3,[5,5,3,1,2]],
  [4,-4,3,[7,3,6,7]], [4,-5,3,[3,2,4,2,3]], [2,-5,1,[1,1,0,1,1]], [4,-5,3,[6,2,1,2,6]], [4,-5,3,[3,6]],
];

const FIRST_CHAR = 0x20;
const LAST_CHAR = 0x7e;

function getGlyph(char: string): Glyph | null {
  const code = char.charCodeAt(0);
  if (code < FIRST_CHAR || code > LAST_CHAR) return null;
  return TOM_THUMB[code - FIRST_CHAR];
}

/** 设备字体无法显示的字符（中文、emoji 等），固件会直接跳过。 */
export function findUnsupportedChars(text: string) {
  return [...new Set([...text].filter((char) => !getGlyph(char)))];
}

export function measureText(text: string) {
  return [...text].reduce((width, char) => width + (getGlyph(char)?.[0] ?? 0), 0);
}

export function createMatrix(color: Rgb = [0, 0, 0]) {
  const pixels = new Uint8ClampedArray(MATRIX_WIDTH * MATRIX_HEIGHT * 3);
  if (color.some(Boolean)) fillMatrix(pixels, color);
  return pixels;
}

export function fillMatrix(pixels: Uint8ClampedArray, color: Rgb) {
  for (let index = 0; index < pixels.length; index += 3) pixels.set(color, index);
}

export function setPixel(pixels: Uint8ClampedArray, x: number, y: number, color: Rgb) {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= MATRIX_WIDTH || py >= MATRIX_HEIGHT) return;
  pixels.set(color, (py * MATRIX_WIDTH + px) * 3);
}

export function getPixel(pixels: Uint8ClampedArray, x: number, y: number): Rgb {
  const index = (y * MATRIX_WIDTH + x) * 3;
  return [pixels[index], pixels[index + 1], pixels[index + 2]];
}

/** 以基线坐标绘制文字，返回绘制结束后的光标 x。colorAt 用于彩虹/多色文本。 */
export function drawText(
  pixels: Uint8ClampedArray,
  text: string,
  cursorX: number,
  baselineY: number,
  color: Rgb | ((charIndex: number) => Rgb),
) {
  let x = cursorX;
  [...text].forEach((char, charIndex) => {
    const glyph = getGlyph(char);
    if (!glyph) return;
    const [advance, yOffset, width, rows] = glyph;
    const charColor = typeof color === 'function' ? color(charIndex) : color;
    rows.forEach((bits, row) => {
      for (let column = 0; column < width; column += 1) {
        if (bits & (1 << (width - 1 - column))) setPixel(pixels, x + column, baselineY + yOffset + row, charColor);
      }
    });
    x += advance;
  });
  return x;
}

export function drawLine(pixels: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number, color: Rgb) {
  let x = Math.round(x0);
  let y = Math.round(y0);
  const endX = Math.round(x1);
  const endY = Math.round(y1);
  const dx = Math.abs(endX - x);
  const dy = -Math.abs(endY - y);
  const sx = x < endX ? 1 : -1;
  const sy = y < endY ? 1 : -1;
  let error = dx + dy;
  for (let guard = 0; guard < 256; guard += 1) {
    setPixel(pixels, x, y, color);
    if (x === endX && y === endY) break;
    const doubled = 2 * error;
    if (doubled >= dy) { error += dy; x += sx; }
    if (doubled <= dx) { error += dx; y += sy; }
  }
}

function drawRect(pixels: Uint8ClampedArray, x: number, y: number, width: number, height: number, color: Rgb) {
  if (width <= 0 || height <= 0) return;
  drawLine(pixels, x, y, x + width - 1, y, color);
  drawLine(pixels, x, y + height - 1, x + width - 1, y + height - 1, color);
  drawLine(pixels, x, y, x, y + height - 1, color);
  drawLine(pixels, x + width - 1, y, x + width - 1, y + height - 1, color);
}

function drawCircle(pixels: Uint8ClampedArray, cx: number, cy: number, radius: number, color: Rgb) {
  let x = radius;
  let y = 0;
  let error = 1 - radius;
  while (x >= y) {
    for (const [px, py] of [[x, y], [y, x], [-y, x], [-x, y], [-x, -y], [-y, -x], [y, -x], [x, -y]]) {
      setPixel(pixels, cx + px, cy + py, color);
    }
    y += 1;
    if (error < 0) error += 2 * y + 1;
    else { x -= 1; error += 2 * (y - x) + 1; }
  }
}

export function rgbToRgb565([r, g, b]: Rgb) {
  return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
}

export function rgb565ToRgb(value: number): Rgb {
  const r = (value >> 11) & 0x1f;
  const g = (value >> 5) & 0x3f;
  const b = value & 0x1f;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

/** 整屏编码为 draw bmp 指令使用的 RGB565 数组。 */
export function matrixToRgb565(pixels: Uint8ClampedArray) {
  const data: number[] = [];
  for (let index = 0; index < pixels.length; index += 3) {
    data.push(rgbToRgb565([pixels[index], pixels[index + 1], pixels[index + 2]]));
  }
  return data;
}

function hueColor(position: number): Rgb {
  const hue = ((position % 1) + 1) % 1 * 6;
  const sector = Math.floor(hue);
  const fraction = hue - sector;
  const rising = Math.round(255 * fraction);
  const falling = 255 - rising;
  return ([
    [255, rising, 0], [falling, 255, 0], [0, 255, rising],
    [0, falling, 255], [rising, 0, 255], [255, 0, falling],
  ] as Rgb[])[sector % 6];
}

function isRgb(value: unknown): value is Rgb {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number' && item >= 0 && item <= 255);
}

function toRgb(value: unknown, fallback: Rgb): Rgb {
  return isRgb(value) ? [value[0], value[1], value[2]] : fallback;
}

function toNumberArray(value: unknown) {
  return Array.isArray(value) ? value.map(Number).filter(Number.isFinite) : [];
}

const DEFAULT_TEXT_COLOR: Rgb = [255, 255, 255];
const ICON_PLACEHOLDER: Rgb = [70, 70, 70];
const MIN_FRAME_MS = 40;
const MAX_SCROLL_FRAMES = 4000;

type TextSegment = { text: string; color: Rgb };

function drawIconPlaceholder(pixels: Uint8ClampedArray, x: number) {
  drawRect(pixels, x, 0, 8, 8, ICON_PLACEHOLDER);
  setPixel(pixels, x + 3, 3, ICON_PLACEHOLDER);
  setPixel(pixels, x + 4, 4, ICON_PLACEHOLDER);
}

function drawChart(pixels: Uint8ClampedArray, values: number[], x0: number, kind: 'line' | 'bar', color: Rgb) {
  const width = MATRIX_WIDTH - x0;
  const points = values.slice(-width);
  if (!points.length) return;
  const max = Math.max(...points);
  const min = kind === 'bar' ? Math.min(0, ...points) : Math.min(...points);
  const range = max - min || 1;
  const toY = (value: number) => MATRIX_HEIGHT - 1 - Math.round(((value - min) / range) * (MATRIX_HEIGHT - 1));
  const step = kind === 'bar' ? Math.max(1, Math.floor(width / points.length)) : width / Math.max(1, points.length - 1);
  points.forEach((value, index) => {
    if (kind === 'bar') {
      const barX = x0 + index * step;
      const barWidth = Math.max(1, step - (step > 2 ? 1 : 0));
      for (let column = 0; column < barWidth; column += 1) drawLine(pixels, barX + column, MATRIX_HEIGHT - 1, barX + column, toY(value), color);
      return;
    }
    if (index === 0) {
      setPixel(pixels, x0, toY(value), color);
      return;
    }
    drawLine(pixels, x0 + (index - 1) * step, toY(points[index - 1]), x0 + index * step, toY(value), color);
  });
}

/** 主机设置 UppercaseLetters=true，通知文字会被转成大写后再渲染 */
function getTextSegments(payload: Record<string, unknown>, color: Rgb): TextSegment[] {
  if (Array.isArray(payload.multiColorText)) {
    return payload.multiColorText
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({ text: String(item.text ?? '').toUpperCase(), color: toRgb(item.color, color) }));
  }
  const text = typeof payload.text === 'string' ? payload.text : typeof payload.data === 'string' ? payload.data : '';
  return text ? [{ text: text.toUpperCase(), color }] : [];
}

function getChartSpec(payload: Record<string, unknown>) {
  const line = toNumberArray(payload.linechart);
  if (line.length) return { kind: 'line' as const, values: line };
  const bar = toNumberArray(payload.barchart);
  return bar.length ? { kind: 'bar' as const, values: bar } : null;
}

/** linechart / barchart 整屏渲染。 */
function renderChartFrame(payload: Record<string, unknown>) {
  const spec = getChartSpec(payload);
  if (!spec) return null;
  const pixels = createMatrix();
  drawChart(pixels, spec.values, 0, spec.kind, toRgb(payload.color, DEFAULT_TEXT_COLOR));
  return pixels;
}

/** notify / temporaryapp 载荷 → 帧序列（静态居中或右向左滚动）。 */
function renderNotification(payload: Record<string, unknown>): MatrixProgram {
  const warnings: string[] = [];
  const baseColor = toRgb(payload.color, DEFAULT_TEXT_COLOR);
  const segments = getTextSegments(payload, baseColor);
  const fullText = segments.map((segment) => segment.text).join('');
  const unsupported = findUnsupportedChars(fullText);
  if (unsupported.length) warnings.push(`设备字体不支持：${unsupported.slice(0, 8).join(' ')}，这些字符不会显示`);

  const hasIcon = payload.icon !== undefined && payload.icon !== null && payload.icon !== '';
  if (hasIcon) warnings.push('图标由主机从 blueforcer.de 云端下载，该云端证书已失效，未缓存的图标可能让主机卡死');
  const moveIcon = hasIcon && payload.moveIcon === true;
  const isRainbow = payload.rainbow === true;
  const progress = typeof payload.progress === 'number' ? Math.min(100, Math.max(0, payload.progress)) : null;
  const progressColor = toRgb(payload.progressColor, [0, 255, 0]);
  const progressBackground = toRgb(payload.progressBackground, [40, 40, 40]);
  const scrollSpeed = typeof payload.scrollSpeed === 'number' && payload.scrollSpeed > 0 ? payload.scrollSpeed : 65;
  const repeat = typeof payload.repeat === 'number' && payload.repeat > 0 ? Math.floor(payload.repeat) : 1;
  const durationMs = (typeof payload.duration === 'number' && payload.duration > 0 ? payload.duration : 5) * 1000;
  const textX0 = hasIcon && !moveIcon ? 9 : 0;

  const base = () => {
    const pixels = createMatrix();
    if (hasIcon && !moveIcon) drawIconPlaceholder(pixels, 0);
    if (progress !== null) {
      const filled = Math.round(((MATRIX_WIDTH - textX0) * progress) / 100);
      for (let x = textX0; x < MATRIX_WIDTH; x += 1) setPixel(pixels, x, MATRIX_HEIGHT - 1, x - textX0 < filled ? progressColor : progressBackground);
    }
    return pixels;
  };

  const paintText = (pixels: Uint8ClampedArray, x: number) => {
    let cursor = x;
    let offset = 0;
    for (const segment of segments) {
      cursor = drawText(pixels, segment.text, cursor, 6, isRainbow
        ? (index) => hueColor((offset + index) / Math.max(8, fullText.length))
        : segment.color);
      offset += [...segment.text].length;
    }
  };

  const chartFrame = renderChartFrame(payload);
  if (chartFrame) return { frames: [{ pixels: chartFrame, durationMs }], loop: true, warnings };

  if (payload.fallingText === true) {
    const words = fullText.split(/\s+/).filter(Boolean);
    const wordMs = typeof payload.scrollSpeed === 'number' && payload.scrollSpeed > 0 ? payload.scrollSpeed : 400;
    return {
      frames: words.map((word, index) => {
        const pixels = createMatrix();
        drawText(pixels, word, Math.floor((MATRIX_WIDTH - measureText(word)) / 2), 6, isRainbow ? hueColor(index / 7) : baseColor);
        return { pixels, durationMs: wordMs + (/[.]$/.test(word) ? 1000 : /,$/.test(word) ? 500 : 0) };
      }),
      loop: true,
      warnings,
    };
  }

  const textWidth = measureText(fullText);
  const iconWidth = moveIcon ? 9 : 0;
  const available = MATRIX_WIDTH - textX0;
  if (textWidth + iconWidth <= available) {
    const pixels = base();
    const x = textX0 + Math.floor((available - textWidth - iconWidth) / 2);
    if (moveIcon) drawIconPlaceholder(pixels, x);
    paintText(pixels, x + iconWidth);
    return { frames: [{ pixels, durationMs }], loop: true, warnings };
  }

  const frames: MatrixFrame[] = [];
  const travel = MATRIX_WIDTH + iconWidth + textWidth;
  for (let pass = 0; pass < repeat && frames.length < MAX_SCROLL_FRAMES; pass += 1) {
    for (let step = 0; step <= travel && frames.length < MAX_SCROLL_FRAMES; step += 1) {
      const pixels = base();
      const x = MATRIX_WIDTH - step;
      if (moveIcon) drawIconPlaceholder(pixels, x);
      paintText(pixels, x + iconWidth);
      if (hasIcon && !moveIcon) {
        for (let y = 0; y < MATRIX_HEIGHT; y += 1) setPixel(pixels, 8, y, [0, 0, 0]);
        drawIconPlaceholder(pixels, 0);
      }
      frames.push({ pixels, durationMs: scrollSpeed });
    }
  }
  return { frames, loop: true, warnings };
}

/** /api/v3/draw 载荷 → 帧序列：每个 show 产出一帧，wait 决定该帧停留时长。 */
function renderDraw(payload: Record<string, unknown>): MatrixProgram {
  const warnings: string[] = [];
  const commands = Array.isArray(payload.draw) ? payload.draw : [];
  const buffer = createMatrix();
  const frames: MatrixFrame[] = [];
  const unsupported = new Set<string>();

  for (const raw of commands) {
    if (!raw || typeof raw !== 'object') continue;
    const command = raw as Record<string, unknown>;
    const color = toRgb(command.color, DEFAULT_TEXT_COLOR);
    const [x, y] = toNumberArray(command.position);
    switch (command.type) {
      case 'fill': fillMatrix(buffer, color); break;
      case 'clear': fillMatrix(buffer, [0, 0, 0]); break;
      case 'pixel': setPixel(buffer, x ?? 0, y ?? 0, color); break;
      case 'line': {
        const [x0, y0] = toNumberArray(command.start);
        const [x1, y1] = toNumberArray(command.end);
        drawLine(buffer, x0 ?? 0, y0 ?? 0, x1 ?? 0, y1 ?? 0, color);
        break;
      }
      case 'rect': {
        const [width, height] = toNumberArray(command.size);
        drawRect(buffer, x ?? 0, y ?? 0, width ?? 0, height ?? 0, color);
        break;
      }
      case 'circle': drawCircle(buffer, x ?? 0, y ?? 0, Number(command.radius) || 0, color); break;
      case 'text': {
        const text = String(command.string ?? '');
        findUnsupportedChars(text).forEach((char) => unsupported.add(char));
        drawText(buffer, text, (x ?? 0) + 1, (y ?? 0) + 5, color);
        break;
      }
      case 'bmp': {
        const [width, height] = toNumberArray(command.size);
        const data = toNumberArray(command.data);
        for (let row = 0; row < (height ?? 0); row += 1) {
          for (let column = 0; column < (width ?? 0); column += 1) {
            const value = data[row * (width ?? 0) + column];
            if (value !== undefined) setPixel(buffer, (x ?? 0) + column, (y ?? 0) + row, rgb565ToRgb(value));
          }
        }
        break;
      }
      case 'show': frames.push({ pixels: buffer.slice(), durationMs: 0 }); break;
      case 'wait': {
        const last = frames.at(-1);
        if (last) last.durationMs += Math.max(0, Number(command.ms) || 0);
        break;
      }
      case 'exit': break;
      default: warnings.push(`未知绘图指令：${String(command.type)}`);
    }
    if (command.type === 'exit') break;
  }

  if (unsupported.size) warnings.push(`设备字体不支持：${[...unsupported].slice(0, 8).join(' ')}，这些字符不会显示`);
  if (!frames.length) warnings.push('缺少 show 指令，设备上不会有任何画面');
  frames.forEach((frame) => { frame.durationMs = Math.max(MIN_FRAME_MS, frame.durationMs); });
  return { frames, loop: true, warnings: [...new Set(warnings)] };
}

export type EncodedMatrixFrame = { rgb565: number[]; durationMs: number };

/** 整屏帧序列的 JSON 形式（RGB565），用于服务端把真实下发的画面交给模拟器预览。 */
export function encodeMatrixFrames(frames: MatrixFrame[]): EncodedMatrixFrame[] {
  return frames.map((frame) => ({ rgb565: matrixToRgb565(frame.pixels), durationMs: frame.durationMs }));
}

export function decodeMatrixFrames(frames: EncodedMatrixFrame[]): MatrixProgram {
  return {
    frames: frames.map((frame) => {
      const pixels = createMatrix();
      frame.rgb565.forEach((value, index) => pixels.set(rgb565ToRgb(value), index * 3));
      return { pixels, durationMs: Math.max(MIN_FRAME_MS, frame.durationMs) };
    }),
    loop: true,
    warnings: [],
  };
}

/**
 * 当前 AWTRIX 2 主机实测会卡死的字段：主机处理它们时依赖
 * 已失效的 blueforcer.de 云端或直接崩溃，必须在发送前拦截。
 */
export const HOST_UNSUPPORTED_FIELDS: Record<string, string> = {
  draw: '绘图指令',
  multiColorText: '多色文字',
  linechart: '折线图',
  barchart: '柱状图',
};

export function findHostUnsupportedFields(payload: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  return Object.keys(HOST_UNSUPPORTED_FIELDS)
    .filter((field) => (payload as Record<string, unknown>)[field] !== undefined)
    .map((field) => HOST_UNSUPPORTED_FIELDS[field]);
}

export function isDrawPayload(payload: unknown): payload is Record<string, unknown> & { draw: unknown[] } {
  return Boolean(payload) && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).draw);
}

/** 将推送载荷渲染成模拟器可播放的帧序列。 */
export function renderAwtrixPayload(payload: unknown): MatrixProgram {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { frames: [], loop: false, warnings: ['载荷必须是 JSON 对象'] };
  }
  const program = isDrawPayload(payload) ? renderDraw(payload) : renderNotification(payload as Record<string, unknown>);
  const unsupported = findHostUnsupportedFields(payload);
  if (unsupported.length) program.warnings.unshift(`当前主机不支持${unsupported.join('、')}（会卡死主机），发送会被拒绝`);
  return program;
}
