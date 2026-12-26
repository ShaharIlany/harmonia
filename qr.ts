// A QR code for a short text (the phones' pairing link), as an SVG. Written here because Harmonia takes no dependency for
// it: byte mode, error correction level M (about 15% of the code may be covered or dirty), versions 1 to 40, the
// smallest that fits. The steps follow ISO/IEC 18004: data bits, error correction, placing the modules, then the mask
// that leaves the pattern easiest to read.

/** For each version (index 0 is unused): error correction codewords in each block, and the number of blocks, at level M. */
const EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

const sizeOf = (version: number) => version * 4 + 17;

/** Where the centres of the small alignment squares are, in both directions. */
function alignmentAt(version: number): number[] {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
  const last = sizeOf(version) - 7;
  return [6, ...Array.from({ length: n - 1 }, (_, i) => last - (n - 2 - i) * step)];
}

/** How many codewords fit once the fixed patterns, the format and the version have taken their modules. */
function codewords(version: number): number {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
    if (version >= 7) bits -= 36;
  }
  return Math.floor(bits / 8);
}
const dataCodewords = (version: number) => codewords(version) - EC_PER_BLOCK[version] * BLOCKS[version];

// ---------- Error correction (Reed-Solomon over GF(256), polynomial 0x11d) ----------

function times(a: number, b: number): number {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >>> 7) * 0x11d);
    r ^= ((b >>> i) & 1) * a;
  }
  return r;
}

/** The generator polynomial of a degree, without its leading 1. */
function generator(degree: number): number[] {
  const g = new Array(degree - 1).fill(0).concat(1);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) g[j] = times(g[j], root) ^ (g[j + 1] ?? 0);
    root = times(root, 2);
  }
  return g;
}

function correction(data: number[], g: number[]): number[] {
  const rest = g.map(() => 0);
  for (const b of data) {
    const factor = b ^ rest.shift()!;
    rest.push(0);
    g.forEach((c, i) => (rest[i] ^= times(c, factor)));
  }
  return rest;
}

// ---------- Text to codewords ----------

function encode(bytes: Uint8Array): { version: number; words: number[] } {
  const countBits = (v: number) => (v < 10 ? 8 : 16);
  let version = 1;
  while (version <= 40 && 4 + countBits(version) + bytes.length * 8 > dataCodewords(version) * 8) version++;
  if (version > 40) throw new Error("The text is too long for a QR code.");

  const bits: number[] = [];
  const put = (value: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, 8);
  const room = dataCodewords(version) * 8;
  put(0, Math.min(4, room - bits.length)); // the end marker
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((n, b) => (n << 1) | b, 0));

  // The data is split into blocks (the later ones may be a codeword longer), each with its own correction. The blocks
  // are then woven together, so a stain on the code costs every block a little rather than one block everything.
  const n = BLOCKS[version];
  const ec = EC_PER_BLOCK[version];
  const total = codewords(version);
  const short = Math.floor(total / n) - ec;
  const longer = total % n;
  const g = generator(ec);
  const blocks: { data: number[]; ec: number[] }[] = [];
  for (let i = 0, at = 0; i < n; i++) {
    const len = short + (i >= n - longer ? 1 : 0);
    const part = data.slice(at, (at += len));
    blocks.push({ data: part, ec: correction(part, g) });
  }
  const words: number[] = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.data.length) words.push(b.data[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) words.push(b.ec[i]);
  return { version, words };
}

// ---------- Codewords to modules ----------

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The code's modules, row by row; true is dark. */
export function qrMatrix(text: string): boolean[][] {
  const { version, words } = encode(new TextEncoder().encode(text));
  const size = sizeOf(version);
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y][x] = on;
    fixed[y][x] = true;
  };

  // the timing lines, the three finder squares with their light border, and the alignment squares
  for (let i = 0; i < size; i++) (set(6, i, i % 2 === 0), set(i, 6, i % 2 === 0));
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
  const at = alignmentAt(version);
  for (const cx of at)
    for (const cy of at) {
      // not where a finder square is
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }

  // The version (from 7 up), twice, with its own error correction.
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      const [a, b] = [size - 11 + (i % 3), Math.floor(i / 3)];
      set(a, b, on);
      set(b, a, on);
    }
  }

  // The level (M is 00) and the mask, twice, around the finder squares.
  const format = (mask: number) => {
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true); // always dark
  };
  format(0); // takes its modules, so the data goes around them

  // The data, in columns two wide, up and down from the bottom right corner.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the timing line
    for (let v = 0; v < size; v++)
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
        if (fixed[y][x] || i >= words.length * 8) continue;
        dark[y][x] = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
  }

  const flip = (mask: number) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x];
  };
  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const p = penalty(dark);
    if (p < least) [best, least] = [mask, p];
    flip(mask); // and back
  }
  flip(best);
  format(best);
  return dark;
}

/** How hard a pattern is to read: long runs, blocks of one colour, things that look like a finder square, imbalance. */
function penalty(m: boolean[][]): number {
  const size = m.length;
  let score = 0;
  const lines = [...m, ...m.map((_, x) => m.map((row) => row[x]))];
  for (const line of lines) {
    for (let i = 0, run = 0; i < size; i++) {
      run = i && line[i] === line[i - 1] ? run + 1 : 1;
      if (run === 5) score += 3;
      else if (run > 5) score++;
    }
    const s = line.map((d) => (d ? "1" : "0")).join("");
    for (const like of ["10111010000", "00001011101"]) for (let at = s.indexOf(like); at >= 0; at = s.indexOf(like, at + 1)) score += 40;
  }
  let on = 0;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (m[y][x]) on++;
      if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) score += 3;
    }
  return score + Math.floor(Math.abs((on * 20) / (size * size) - 10)) * 10;
}

/** The code as an SVG: black on white whatever the page's theme, with the light margin scanners need. */
export function qrSvg(text: string): string {
  const m = qrMatrix(text);
  const margin = 4;
  const size = m.length + margin * 2;
  // One path of horizontal runs, so no seams show between modules.
  const runs = m.flatMap((row, y) => {
    const out: string[] = [];
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let w = 1;
      while (row[x + w]) w++;
      out.push(`M${x + margin} ${y + margin}h${w}v1h-${w}z`);
      x += w;
    }
    return out;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${runs.join("")}"/></svg>`;
}
