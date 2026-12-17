// Reading single tiles out of a PMTiles file on the web (version 3,
// https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md), by ranges: its header and root directory once, a
// leaf directory when a tile under it is first wanted, then the tile's own bytes. That's how the height map
// (server/maps/terrain.ts) gets the tiles the map shows from Mapterhorn's files, without downloading the 9.9 TB. The
// same reader reads the downloaded street map (a file in the map data folder, `FileArchive`), or Archmarshal's copy of
// it by ranges over HTTP (`RemoteArchive` with its address), for server/maps/streets.ts.
import fs from "node:fs";
import zlib from "node:zlib";

export interface Header {
  rootOffset: number; rootLength: number; metaOffset: number; metaLength: number; leafOffset: number; leafLength: number;
  dataOffset: number; dataLength: number; internal: number; minZoom: number; maxZoom: number;
  /** How the tiles themselves are compressed (0 unknown, 1 none, 2 gzip, 3 brotli, 4 zstd). */
  tileCompression: number;
}
export interface Entry { id: number; offset: number; length: number; run: number }

const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));

export function readHeader(b: Uint8Array): Header {
  if (b.length < 127 || new TextDecoder().decode(b.subarray(0, 7)) !== "PMTiles" || b[7] !== 3) throw new Error("That isn't a PMTiles file of version 3.");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    rootOffset: u64(v, 8), rootLength: u64(v, 16), metaOffset: u64(v, 24), metaLength: u64(v, 32), leafOffset: u64(v, 40), leafLength: u64(v, 48),
    dataOffset: u64(v, 56), dataLength: u64(v, 64), internal: b[97], tileCompression: b[98], minZoom: b[100], maxZoom: b[101],
  };
}

/** A directory unpacked is a few MB at most. */
const UNPACKED = 64 << 20;
export function unpack(b: Uint8Array, how: number): Uint8Array {
  if (how === 0 || how === 1) return b;
  if (how === 2) return zlib.gunzipSync(b, { maxOutputLength: UNPACKED });
  if (how === 3) return zlib.brotliDecompressSync(b, { maxOutputLength: UNPACKED });
  throw new Error("This PMTiles file's directories are compressed in a way that can't be read here (zstd).");
}

/** A directory: varints, column by column (ids as differences, run lengths, lengths, offsets with 0 for "right after
 *  the one before"). */
export function readDirectory(raw: Uint8Array, how: number): Entry[] {
  const b = unpack(raw, how);
  let at = 0;
  // (Numbers past 2^53 don't occur: tile ids to zoom 26 and offsets of files under 9 PB.)
  const varint = () => { let n = 0, mul = 1, byte: number; do { if (at >= b.length) throw new Error("This PMTiles file is damaged."); byte = b[at++]; n += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80); return n; };
  const count = varint();
  if (count > b.length / 4) throw new Error("This PMTiles file is damaged."); // (Four numbers each: more can't be in it.)
  const out: Entry[] = Array.from({ length: count }, () => ({ id: 0, offset: 0, length: 0, run: 0 }));
  let last = 0;
  for (const e of out) { last += varint(); e.id = last; }
  for (const e of out) e.run = varint();
  for (const e of out) e.length = varint();
  out.forEach((e, i) => { const v = varint(); e.offset = v === 0 && i > 0 ? out[i - 1].offset + out[i - 1].length : v - 1; });
  return out;
}

/** A tile's number: every tile of the zoom levels before it, then its place along the Hilbert curve of its level. */
export function tileId(z: number, x: number, y: number): number {
  // (As PMTiles' own code does it: the low bits are all that count, so the coordinates may run negative.)
  const xy = [x, y];
  let d = 0;
  for (let s = 2 ** z / 2; s >= 1; s /= 2) {
    const rx = (xy[0] & s) > 0 ? 1 : 0, ry = (xy[1] & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { xy[0] = s - 1 - xy[0]; xy[1] = s - 1 - xy[1]; }
      [xy[0], xy[1]] = [xy[1], xy[0]];
    }
  }
  return (4 ** z - 1) / 3 + d;
}

/** The entry that holds tile `id`, or the leaf directory to look in (`run` 0), or null: the file has no such tile. */
export function findEntry(entries: Entry[], id: number): Entry | null {
  let lo = 0, hi = entries.length - 1;
  while (lo <= hi) {
    const k = (lo + hi) >> 1, c = id - entries[k].id;
    if (c > 0) lo = k + 1; else if (c < 0) hi = k - 1; else return entries[k];
  }
  if (hi >= 0) { const e = entries[hi]; if (e.run === 0 || id - e.id < e.run) return e; }
  return null;
}

/** The most asked for at once. */
const RANGE_MAX = 64 << 20;
/** Reads bytes `[from, to)` of a file on the web: exactly those, or an error (`short`: the file may end before `to`). The
 *  files are hundreds of GB, so a server that sends the whole one instead is refused, not read. */
export async function readRange(url: string, from: number, to: number, signal: AbortSignal = AbortSignal.timeout(60_000), short = false): Promise<Uint8Array> {
  const want = to - from, host = new URL(url).host;
  if (!(want > 0 && want <= RANGE_MAX)) throw new Error("This PMTiles file is damaged.");
  const r = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}`, "user-agent": "Trip planner map data" }, signal, redirect: "follow" });
  const starts = /^bytes (\d+)-/.exec(r.headers.get("content-range") || "")?.[1];
  if (r.status !== 206 || !r.body || (starts !== undefined && Number(starts) !== from)) {
    await r.body?.cancel().catch(() => {});
    throw new Error(r.status === 206 || r.status === 200 ? `${host} didn't send the part that was asked for.` : `${host} answered ${r.status}.`);
  }
  const out = new Uint8Array(want), reader = r.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > want) { await reader.cancel().catch(() => {}); throw new Error(`${host} sent more than was asked for.`); }
    out.set(value, got); got += value.length;
  }
  if (got < want && !short) throw new Error(`${host} broke off.`);
  return out.subarray(0, got);
}

/** Reads bytes `[from, to)` of an archive (`short`: it may end before `to`). */
type Reader = (from: number, to: number, short?: boolean) => Promise<Uint8Array>;

/** One PMTiles file, its directories read as they're needed and kept (leaves: the last few hundred). */
export class Archive {
  private head: Promise<{ h: Header; root: Entry[] }> | null = null;
  private leaves = new Map<number, Promise<Entry[]>>();
  constructor(private readonly read: Reader) {}

  private start() {
    return (this.head ||= this.read(0, 16384, true).then(async (first) => {
      const h = readHeader(first);
      const rootBytes = h.rootOffset + h.rootLength <= first.length ? first.subarray(h.rootOffset, h.rootOffset + h.rootLength) : await this.read(h.rootOffset, h.rootOffset + h.rootLength);
      return { h, root: readDirectory(rootBytes, h.internal) };
    }).catch((e) => { this.head = null; throw e; }));
  }
  /** The file's header (its zooms, how its tiles are compressed). */
  async header(): Promise<Header> { return (await this.start()).h; }

  private leaf(h: Header, e: Entry): Promise<Entry[]> {
    const at = h.leafOffset + e.offset;
    let got = this.leaves.get(at);
    if (!got) {
      got = this.read(at, at + e.length).then((b) => readDirectory(b, h.internal)).catch((x) => { this.leaves.delete(at); throw x; });
      this.leaves.set(at, got);
      if (this.leaves.size > 400) this.leaves.delete(this.leaves.keys().next().value!);
    }
    return got;
  }

  /** Where tile z/x/y's bytes are in the file, or null when the file has none. */
  async locate(z: number, x: number, y: number): Promise<{ offset: number; length: number } | null> {
    const { h, root } = await this.start();
    if (z < h.minZoom || z > h.maxZoom) return null;
    const id = tileId(z, x, y);
    let dir = root;
    for (let depth = 0; depth < 4; depth++) {
      const e = findEntry(dir, id);
      if (!e) return null;
      if (e.run > 0) return { offset: h.dataOffset + e.offset, length: e.length };
      dir = await this.leaf(h, e);
    }
    return null;
  }

  /** Tile z/x/y's bytes as they are in the file (compressed as the header says), or null when it has none. */
  async tile(z: number, x: number, y: number): Promise<Uint8Array | null> {
    const at = await this.locate(z, x, y);
    return at ? this.read(at.offset, at.offset + at.length) : null;
  }
}

/** A PMTiles file on the web (or another program's, on this computer), read by ranges. */
export class RemoteArchive extends Archive {
  constructor(readonly url: string) { super((from, to, short) => readRange(url, from, to, undefined, short)); }
}

/** A PMTiles file in a folder here. Opened for each read: the file may be replaced by a newer version any time. */
export class FileArchive extends Archive {
  constructor(readonly file: string) {
    super(async (from, to, short) => {
      if (!(to - from > 0 && to - from <= RANGE_MAX)) throw new Error("This PMTiles file is damaged.");
      const fh = await fs.promises.open(file, "r");
      try {
        const out = new Uint8Array(to - from);
        const { bytesRead } = await fh.read(out, 0, out.length, from);
        if (bytesRead < out.length && !short) throw new Error("This PMTiles file is damaged (it ends too soon).");
        return out.subarray(0, bytesRead);
      } finally { await fh.close(); }
    });
  }
}
