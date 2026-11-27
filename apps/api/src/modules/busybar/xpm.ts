// Steam avatars as XPM2 text, the only picture format a BUSY Bar app can draw without uploading files first.
// Steam serves avatars as baseline JPEG; the bar draws neither JPEG nor anything over 32 colours in XPM, so the
// picture is decoded here, scaled down and quantised. Progressive JPEGs are not decoded: decodeJpeg returns null.

export interface RgbImage {
  width: number;
  height: number;
  /** r, g, b per pixel, row by row */
  rgb: Uint8Array;
}

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// SOF markers other than baseline (C0) and extended sequential (C1): progressive, lossless, arithmetic
const UNSUPPORTED_SOF = new Set([0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

interface Huffman {
  maxcode: number[];
  valptr: number[];
  mincode: number[];
  values: number[];
}

interface Component {
  id: number;
  h: number;
  v: number;
  tq: number;
  td: number;
  ta: number;
  pred: number;
  plane: Uint8Array;
  planeWidth: number;
}

const buildHuffman = (counts: number[], values: number[]): Huffman => {
  const maxcode: number[] = [];
  const valptr: number[] = [];
  const mincode: number[] = [];
  let code = 0;
  let k = 0;
  for (let len = 0; len < 16; len++) {
    if (counts[len] === 0) {
      maxcode[len] = -1;
    } else {
      valptr[len] = k;
      mincode[len] = code;
      code += counts[len];
      k += counts[len];
      maxcode[len] = code - 1;
    }
    code <<= 1;
  }
  return { maxcode, valptr, mincode, values };
};

/** cos((2x+1)uπ/16)·c(u), indexed [u*8+x] */
const COS = Array.from({ length: 64 }, (_, i) => {
  const u = Math.floor(i / 8);
  const x = i % 8;
  return (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});

/** A received JPEG magnitude of n bits as a signed value */
const extend = (v: number, n: number) => (n === 0 ? 0 : v < 1 << (n - 1) ? v - (1 << n) + 1 : v);

const hex = (v: number) => v.toString(16).padStart(2, "0");

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** Separable 8×8 inverse DCT of dequantised coefficients in natural order */
const idct = (block: Float64Array, out: Uint8Array) => {
  const tmp = new Float64Array(64);
  for (let v = 0; v < 8; v++) {
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) s += COS[u * 8 + x] * block[v * 8 + u];
      tmp[v * 8 + x] = s / 2;
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) s += COS[v * 8 + y] * tmp[v * 8 + x];
      out[y * 8 + x] = clamp(s / 2 + 128);
    }
  }
};

/** Decodes a baseline JPEG; null for anything else or broken data */
export const decodeJpeg = (data: Uint8Array): RgbImage | null => {
  try {
    return decode(data);
  } catch {
    return null;
  }
};

const decode = (data: Uint8Array): RgbImage | null => {
  const u16 = (p: number) => (data[p] << 8) | data[p + 1];
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;

  const qt: number[][] = [];
  const dc: Huffman[] = [];
  const ac: Huffman[] = [];
  let comps: Component[] = [];
  let width = 0;
  let height = 0;
  let restart = 0;
  let pos = 2;

  while (pos < data.length) {
    if (data[pos] !== 0xff) return null;
    const marker = data[pos + 1];
    pos += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) return null;
    const end = pos + u16(pos);
    const seg = pos + 2;

    if (marker === 0xdb) {
      for (let p = seg; p < end;) {
        const precision = data[p] >> 4;
        const id = data[p] & 15;
        p++;
        qt[id] = Array.from({ length: 64 }, (_, i) => (precision ? u16(p + i * 2) : data[p + i]));
        p += precision ? 128 : 64;
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      height = u16(seg + 1);
      width = u16(seg + 3);
      comps = Array.from({ length: data[seg + 5] }, (_, i) => {
        const p = seg + 6 + i * 3;
        return {
          id: data[p],
          h: data[p + 1] >> 4,
          v: data[p + 1] & 15,
          tq: data[p + 2],
          td: 0,
          ta: 0,
          pred: 0,
          plane: new Uint8Array(0),
          planeWidth: 0,
        };
      });
    } else if (UNSUPPORTED_SOF.has(marker)) {
      return null;
    } else if (marker === 0xc4) {
      for (let p = seg; p < end;) {
        const tableClass = data[p] >> 4;
        const id = data[p] & 15;
        const counts = Array.from(data.subarray(p + 1, p + 17));
        const total = counts.reduce((a, b) => a + b, 0);
        const values = Array.from(data.subarray(p + 17, p + 17 + total));
        p += 17 + total;
        (tableClass === 0 ? dc : ac)[id] = buildHuffman(counts, values);
      }
    } else if (marker === 0xdd) {
      restart = u16(seg);
    } else if (marker === 0xda) {
      for (let i = 0; i < data[seg]; i++) {
        const c = comps.find((x) => x.id === data[seg + 1 + i * 2]);
        if (!c) return null;
        c.td = data[seg + 2 + i * 2] >> 4;
        c.ta = data[seg + 2 + i * 2] & 15;
      }
      if (!width || !height || comps.length === 0) return null;
      decodeScan(data, end, comps, qt, dc, ac, width, height, restart);
      return toRgb(comps, width, height);
    }
    pos = end;
  }
  return null;
};

const decodeScan = (
  data: Uint8Array,
  start: number,
  comps: Component[],
  qt: number[][],
  dc: Huffman[],
  ac: Huffman[],
  width: number,
  height: number,
  restart: number,
) => {
  let pos = start;
  let bits = 0;
  let nbits = 0;

  const readBit = () => {
    if (nbits === 0) {
      let byte = data[pos++] ?? 0;
      if (byte === 0xff) {
        if (data[pos] === 0) pos++;
        else byte = 0; // a marker: pad with zeros
      }
      bits = byte;
      nbits = 8;
    }
    nbits--;
    return (bits >> nbits) & 1;
  };
  const receive = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | readBit();
    return v;
  };
  const huff = (h: Huffman) => {
    let code = readBit();
    for (let len = 0; len < 16; len++) {
      if (h.maxcode[len] !== -1 && code <= h.maxcode[len]) {
        return h.values[h.valptr[len] + code - h.mincode[len]];
      }
      code = (code << 1) | readBit();
    }
    throw new Error("Bad Huffman code");
  };

  const hmax = Math.max(...comps.map((c) => c.h));
  const vmax = Math.max(...comps.map((c) => c.v));
  const single = comps.length === 1;
  const mcuX = Math.ceil(width / (single ? 8 : 8 * hmax));
  const mcuY = Math.ceil(height / (single ? 8 : 8 * vmax));
  for (const c of comps) {
    c.planeWidth = single ? mcuX * 8 : mcuX * c.h * 8;
    c.plane = new Uint8Array(c.planeWidth * (single ? mcuY * 8 : mcuY * c.v * 8));
    c.pred = 0;
  }

  const block = new Float64Array(64);
  const samples = new Uint8Array(64);
  const decodeBlock = (c: Component, bx: number, by: number) => {
    const q = qt[c.tq];
    const hdc = dc[c.td];
    const hac = ac[c.ta];
    if (!q || !hdc || !hac) throw new Error("Missing JPEG table");
    block.fill(0);
    const t = huff(hdc);
    c.pred += extend(receive(t), t);
    block[0] = c.pred * q[0];
    for (let k = 1; k < 64;) {
      const rs = huff(hac);
      const r = rs >> 4;
      const s = rs & 15;
      if (s === 0) {
        if (r !== 15) break;
        k += 16;
        continue;
      }
      k += r;
      if (k > 63) break;
      block[ZIGZAG[k]] = extend(receive(s), s) * q[k];
      k++;
    }
    idct(block, samples);
    for (let y = 0; y < 8; y++) {
      c.plane.set(samples.subarray(y * 8, y * 8 + 8), (by * 8 + y) * c.planeWidth + bx * 8);
    }
  };

  let mcu = 0;
  for (let my = 0; my < mcuY; my++) {
    for (let mx = 0; mx < mcuX; mx++) {
      if (restart && mcu > 0 && mcu % restart === 0) {
        nbits = 0;
        while (
          pos < data.length - 1 &&
          !(data[pos] === 0xff && data[pos + 1] >= 0xd0 && data[pos + 1] <= 0xd7)
        ) {
          pos++;
        }
        pos += 2;
        for (const c of comps) c.pred = 0;
      }
      if (single) {
        decodeBlock(comps[0], mx, my);
      } else {
        for (const c of comps) {
          for (let v = 0; v < c.v; v++) {
            for (let h = 0; h < c.h; h++) decodeBlock(c, mx * c.h + h, my * c.v + v);
          }
        }
      }
      mcu++;
    }
  }
};

const toRgb = (comps: Component[], width: number, height: number): RgbImage => {
  const hmax = Math.max(...comps.map((c) => c.h));
  const vmax = Math.max(...comps.map((c) => c.v));
  const sample = (c: Component, x: number, y: number) =>
    c.plane[Math.floor((y * c.v) / vmax) * c.planeWidth + Math.floor((x * c.h) / hmax)] ?? 0;

  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const luma = sample(comps[0], x, y);
      if (comps.length < 3) {
        rgb.fill(luma, i, i + 3);
        continue;
      }
      const cb = sample(comps[1], x, y) - 128;
      const cr = sample(comps[2], x, y) - 128;
      rgb[i] = clamp(luma + 1.402 * cr);
      rgb[i + 1] = clamp(luma - 0.344136 * cb - 0.714136 * cr);
      rgb[i + 2] = clamp(luma + 1.772 * cb);
    }
  }
  return { width, height, rgb };
};

/** Box-filter downscale to size × size */
export const resize = (img: RgbImage, size: number): RgbImage => {
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const y0 = Math.floor((y * img.height) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / size));
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor((x * img.width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / size));
      const sum = [0, 0, 0];
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          for (let c = 0; c < 3; c++) sum[c] += img.rgb[(yy * img.width + xx) * 3 + c];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < 3; c++) rgb[(y * size + x) * 3 + c] = Math.round(sum[c] / n);
    }
  }
  return { width: size, height: size, rgb };
};

/** The square in the middle of a picture, `fraction` of its side: more face, less background */
export const cropCentre = (img: RgbImage, fraction: number): RgbImage => {
  const side = Math.max(1, Math.round(Math.min(img.width, img.height) * fraction));
  const x0 = Math.floor((img.width - side) / 2);
  const y0 = Math.floor((img.height - side) / 2);
  const rgb = new Uint8Array(side * side * 3);
  for (let y = 0; y < side; y++) {
    const from = ((y0 + y) * img.width + x0) * 3;
    rgb.set(img.rgb.subarray(from, from + side * 3), y * side * 3);
  }
  return { width: side, height: side, rgb };
};

export interface Enhance {
  /** 1 leaves it; above 1 spreads the tones apart around the picture's mean */
  contrast: number;
  /** 1 leaves it; above 1 pushes colours away from grey */
  saturation: number;
  /** 0 leaves it; more brings edges out against their neighbours (an unsharp mask) */
  sharpen: number;
}

/**
 * Small pictures on LEDs lose contrast and colour: the box filter averages them towards grey. This gives some
 * back, and sharpens edges blurred by the same averaging.
 */
export const enhance = (img: RgbImage, { contrast, saturation, sharpen }: Enhance): RgbImage => {
  const { width, height } = img;
  const n = width * height;
  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += 0.299 * img.rgb[i * 3] + 0.587 * img.rgb[i * 3 + 1] + 0.114 * img.rgb[i * 3 + 2];
  }
  mean /= n;
  const at = (x: number, y: number, c: number) =>
    img.rgb[
      (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 3 + c
    ];
  const rgb = new Uint8Array(n * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const px = [0, 1, 2].map((c) => {
        let blur = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) blur += at(x + dx, y + dy, c);
        const v = img.rgb[i + c];
        return v + sharpen * (v - blur / 9);
      });
      const luma = 0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2];
      for (let c = 0; c < 3; c++) {
        const saturated = luma + (px[c] - luma) * saturation;
        rgb[i + c] = clamp(mean + (saturated - mean) * contrast);
      }
    }
  }
  return { width, height, rgb };
};

/** The bar's XPM limit */
export const MAX_XPM_COLORS = 32;
const XPM_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef";

/**
 * The picture's own palette of at most `colors`: starting from its most common colours (4 bits per channel),
 * refined a few rounds so each palette colour is the mean of the pixels nearest it (k-means). A small palette
 * fitted this way keeps faces cleaner on the bar than many colours picked by count.
 */
const paletteOf = (img: RgbImage, colors: number): number[][] => {
  const n = img.width * img.height;
  const counts = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const key =
      ((img.rgb[i * 3] >> 4) << 8) | ((img.rgb[i * 3 + 1] >> 4) << 4) | (img.rgb[i * 3 + 2] >> 4);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let palette = [...counts.keys()]
    .toSorted((a, b) => counts.get(b)! - counts.get(a)! || a - b)
    .slice(0, colors)
    .map((key) => [((key >> 8) & 15) * 17, ((key >> 4) & 15) * 17, (key & 15) * 17]);
  const owner = new Uint8Array(n);
  for (let round = 0; round < 8; round++) {
    const sums = palette.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const k = nearestOf(palette, img.rgb[i * 3], img.rgb[i * 3 + 1], img.rgb[i * 3 + 2]);
      owner[i] = k;
      for (let c = 0; c < 3; c++) sums[k][c] += img.rgb[i * 3 + c];
      sums[k][3]++;
    }
    palette = palette.map((p, k) =>
      sums[k][3] ? [0, 1, 2].map((c) => Math.round(sums[k][c] / sums[k][3])) : p,
    );
  }
  // colours no pixel took, and doubles after rounding, are dropped
  const seen = new Set<string>();
  return palette.filter((p) => {
    const key = p.join(",");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const nearestOf = (palette: number[][], r: number, g: number, b: number) => {
  let best = 0;
  let bestDistance = Infinity;
  palette.forEach(([pr, pg, pb], k) => {
    // weighted the way eyes see differences: green most, blue least
    const distance = 3 * (r - pr) ** 2 + 4 * (g - pg) ** 2 + 2 * (b - pb) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = k;
    }
  });
  return best;
};

/** XPM2 text with at most `colors` colours (the bar takes 32), fitted to the picture */
export const toXpm = (img: RgbImage, colors = MAX_XPM_COLORS): string => {
  const palette = paletteOf(img, Math.min(colors, MAX_XPM_COLORS));
  const lines = ["! XPM2", `${img.width} ${img.height} ${palette.length} 1`];
  palette.forEach(([r, g, b], i) => lines.push(`${XPM_CHARS[i]} c #${hex(r)}${hex(g)}${hex(b)}`));
  for (let y = 0; y < img.height; y++) {
    let row = "";
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 3;
      row += XPM_CHARS[nearestOf(palette, img.rgb[i], img.rgb[i + 1], img.rgb[i + 2])];
    }
    lines.push(row);
  }
  return lines.join("\n");
};

/** How a picture is made for one place on the bar */
export interface PictureSpec extends Enhance {
  size: number;
  /** The part of the picture kept, from its middle; 1 keeps it whole */
  crop: number;
  colors: number;
}

/** The picture of a profile beside two lines of text: 14×14 inside the bar's 1 px margin */
export const PICTURE: PictureSpec = {
  size: 14,
  crop: 0.86,
  contrast: 1.12,
  saturation: 1.25,
  sharpen: 0.35,
  colors: 16,
};
/** A friend's face in a row of them: 7×7, cropped closer so the face fills it */
export const FACE: PictureSpec = {
  size: 7,
  crop: 0.7,
  contrast: 1.2,
  saturation: 1.35,
  sharpen: 0.2,
  colors: 10,
};
/** A game's icon: Steam draws it to fill the square, so none of it is cut */
export const ICON: PictureSpec = {
  size: 14,
  crop: 1,
  contrast: 1.08,
  saturation: 1.2,
  sharpen: 0.3,
  colors: 16,
};

/** A picture for the bar from a big source: cut, scaled down once, given back contrast and colour, quantised */
export const barPicture = (img: RgbImage, spec: PictureSpec): string =>
  toXpm(
    enhance(resize(spec.crop < 1 ? cropCentre(img, spec.crop) : img, spec.size), spec),
    spec.colors,
  );
