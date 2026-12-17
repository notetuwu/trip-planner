// Vector tiles (Mapbox Vector Tile 2.1, https://github.com/mapbox/vector-tile-spec), read and written again: only the
// layers and the features' properties, never their shapes (a feature's geometry is kept as the bytes it came as). That's
// all streets.ts needs to give the downloaded street map (Protomaps' layout) the layout the planner's map styles read.
//
// Protocol Buffers by hand: a tile is a list of layers (field 3); a layer has its name (1), features (2), keys (3),
// values (4), extent (5) and version (15); a feature its id (1), tags (2, packed: key and value indexes in turns), type
// (3) and geometry (4, packed).

export type Value = string | number | boolean;
export interface Feature { id?: number; type: number; geometry: Uint8Array; props: Record<string, Value> }
export interface Layer { name: string; extent: number; features: Feature[] }

// ---- Reading ----------------------------------------------------------------------------------------------------------

class Reader {
  at = 0;
  constructor(readonly b: Uint8Array, readonly end = b.length) {}
  varint(): number {
    let n = 0, mul = 1, byte: number;
    do {
      if (this.at >= this.end) throw new Error("This vector tile is damaged.");
      byte = this.b[this.at++];
      n += (byte & 0x7f) * mul; mul *= 128;
    } while (byte & 0x80);
    return n;
  }
  /** A length-delimited field: its bytes. */
  bytes(): Uint8Array { const n = this.varint(), from = this.at; this.at += n; if (this.at > this.end) throw new Error("This vector tile is damaged."); return this.b.subarray(from, this.at); }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.at += 8;
    else if (wire === 2) this.at += this.varint();
    else if (wire === 5) this.at += 4;
    else throw new Error("This vector tile is damaged.");
  }
}
const utf8 = new TextDecoder();

function readValue(b: Uint8Array): Value {
  const r = new Reader(b);
  let v: Value = "";
  while (r.at < r.end) {
    const tag = r.varint(), field = tag >> 3, wire = tag & 7;
    if (field === 1 && wire === 2) v = utf8.decode(r.bytes());
    else if (field === 2 && wire === 5) { v = new DataView(b.buffer, b.byteOffset + r.at, 4).getFloat32(0, true); r.at += 4; }
    else if (field === 3 && wire === 1) { v = new DataView(b.buffer, b.byteOffset + r.at, 8).getFloat64(0, true); r.at += 8; }
    else if (field === 4 && wire === 0) { const n = r.varint(); v = n >= 2 ** 63 ? n - 2 ** 64 : n; }
    else if (field === 5 && wire === 0) v = r.varint();
    else if (field === 6 && wire === 0) { const n = r.varint(); v = n % 2 ? -(n + 1) / 2 : n / 2; }
    else if (field === 7 && wire === 0) v = r.varint() !== 0;
    else r.skip(wire);
  }
  return v;
}

function readLayer(b: Uint8Array): Layer {
  const r = new Reader(b);
  let name = "", extent = 4096;
  const keys: string[] = [], values: Value[] = [], raw: Uint8Array[] = [];
  while (r.at < r.end) {
    const tag = r.varint(), field = tag >> 3, wire = tag & 7;
    if (field === 1 && wire === 2) name = utf8.decode(r.bytes());
    else if (field === 2 && wire === 2) raw.push(r.bytes());
    else if (field === 3 && wire === 2) keys.push(utf8.decode(r.bytes()));
    else if (field === 4 && wire === 2) values.push(readValue(r.bytes()));
    else if (field === 5 && wire === 0) extent = r.varint();
    else r.skip(wire);
  }
  const features = raw.map((fb): Feature => {
    const f = new Reader(fb);
    const out: Feature = { type: 0, geometry: new Uint8Array(0), props: {} };
    while (f.at < f.end) {
      const tag = f.varint(), field = tag >> 3, wire = tag & 7;
      if (field === 1 && wire === 0) out.id = f.varint();
      else if (field === 2 && wire === 2) {
        const tr = new Reader(f.bytes());
        while (tr.at < tr.end) { const k = keys[tr.varint()], v = values[tr.varint()]; if (k !== undefined && v !== undefined) out.props[k] = v; }
      }
      else if (field === 3 && wire === 0) out.type = f.varint();
      else if (field === 4 && wire === 2) out.geometry = f.bytes();
      else f.skip(wire);
    }
    return out;
  });
  return { name, extent, features };
}

/** The layers of a tile (uncompressed). */
export function readTile(b: Uint8Array): Layer[] {
  const r = new Reader(b), out: Layer[] = [];
  while (r.at < r.end) {
    const tag = r.varint(), field = tag >> 3, wire = tag & 7;
    if (field === 3 && wire === 2) out.push(readLayer(r.bytes()));
    else r.skip(wire);
  }
  return out;
}

// ---- Writing ----------------------------------------------------------------------------------------------------------

class Writer {
  private parts: number[] = [];
  private chunks: Uint8Array[] = [];
  private flush() { if (this.parts.length) { this.chunks.push(Uint8Array.from(this.parts)); this.parts = []; } }
  varint(n: number) {
    // (Above 2^31 the bit operators don't reach: divided instead.)
    while (n >= 0x80) { this.parts.push((n % 128) | 0x80); n = Math.floor(n / 128); }
    this.parts.push(n);
  }
  tag(field: number, wire: number) { this.varint(field * 8 + wire); }
  bytes(field: number, b: Uint8Array) { this.tag(field, 2); this.varint(b.length); this.flush(); this.chunks.push(b); }
  string(field: number, s: string) { this.bytes(field, utf8e.encode(s)); }
  double(field: number, v: number) { this.tag(field, 1); const d = new Uint8Array(8); new DataView(d.buffer).setFloat64(0, v, true); this.flush(); this.chunks.push(d); }
  done(): Uint8Array {
    this.flush();
    const n = this.chunks.reduce((a, c) => a + c.length, 0), out = new Uint8Array(n);
    let at = 0;
    for (const c of this.chunks) { out.set(c, at); at += c.length; }
    return out;
  }
}
const utf8e = new TextEncoder();

function writeValue(v: Value): Uint8Array {
  const w = new Writer();
  if (typeof v === "string") w.string(1, v);
  else if (typeof v === "boolean") { w.tag(7, 0); w.varint(v ? 1 : 0); }
  else if (Number.isInteger(v) && Math.abs(v) < 2 ** 53) {
    if (v >= 0) { w.tag(5, 0); w.varint(v); } else { w.tag(6, 0); w.varint(-2 * v - 1); }
  } else w.double(3, v);
  return w.done();
}

function writeLayer(l: Layer): Uint8Array {
  const w = new Writer();
  w.tag(15, 0); w.varint(2);
  w.string(1, l.name);
  const keys = new Map<string, number>(), values = new Map<string, number>(), valueList: Value[] = [];
  for (const f of l.features) {
    const fw = new Writer();
    if (f.id !== undefined) { fw.tag(1, 0); fw.varint(f.id); }
    const tags = new Writer();
    for (const [k, v] of Object.entries(f.props)) {
      if (v === undefined || v === null || v === "") continue;
      let ki = keys.get(k);
      if (ki === undefined) { ki = keys.size; keys.set(k, ki); }
      const vk = `${typeof v}:${v}`;
      let vi = values.get(vk);
      if (vi === undefined) { vi = valueList.length; values.set(vk, vi); valueList.push(v); }
      tags.varint(ki); tags.varint(vi);
    }
    fw.bytes(2, tags.done());
    fw.tag(3, 0); fw.varint(f.type);
    fw.bytes(4, f.geometry);
    w.bytes(2, fw.done());
  }
  for (const k of keys.keys()) w.string(3, k);
  for (const v of valueList) w.bytes(4, writeValue(v));
  w.tag(5, 0); w.varint(l.extent);
  return w.done();
}

/** A tile of these layers (uncompressed). Layers without features are left out. */
export function writeTile(layers: Layer[]): Uint8Array {
  const w = new Writer();
  for (const l of layers) if (l.features.length) w.bytes(3, writeLayer(l));
  return w.done();
}
