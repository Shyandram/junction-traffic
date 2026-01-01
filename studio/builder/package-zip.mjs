// A minimal zip writer and reader with no dependency: entries are stored (method 0, no compression), names are UTF-8, the time stamp
// is fixed at 1980-01-01 00:00 so the same entries always give the same bytes. This is enough for a package folder (a few JSON
// files); every unzip tool reads it. readZip checks the CRC of each entry and only understands what createZip writes.

const TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01 00:00:00
const UTF8_FLAG = 0x0800;
const bytesOf = data => (typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data));

// entries: [{ name: "dir/file.json", data: string | Uint8Array }] -> Buffer
export function createZip(entries) {
  const seen = new Set();
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    if (typeof name !== "string" || !name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) throw new Error(`bad zip entry name: ${name}`);
    if (seen.has(name)) throw new Error(`duplicate zip entry: ${name}`);
    seen.add(name);
    const nameBytes = Buffer.from(name, "utf8"), body = bytesOf(data), crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(10, 4); local.writeUInt16LE(UTF8_FLAG, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(10, 6); central.writeUInt16LE(UTF8_FLAG, 8); central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12); central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// Buffer -> Map(name -> Buffer). Throws on a bad structure, a compressed entry or a CRC mismatch.
export function readZip(buffer) {
  const at = buffer.length - 22;
  if (at < 0 || buffer.readUInt32LE(at) !== 0x06054b50) throw new Error("not a zip file (no end record)");
  const count = buffer.readUInt16LE(at + 10);
  let position = buffer.readUInt32LE(at + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(position) !== 0x02014b50) throw new Error("bad central directory");
    const method = buffer.readUInt16LE(position + 10), crc = buffer.readUInt32LE(position + 16), size = buffer.readUInt32LE(position + 24);
    const nameLength = buffer.readUInt16LE(position + 28), extra = buffer.readUInt16LE(position + 30), comment = buffer.readUInt16LE(position + 32), local = buffer.readUInt32LE(position + 42);
    const name = buffer.toString("utf8", position + 46, position + 46 + nameLength);
    if (method !== 0) throw new Error(`entry ${name} is compressed (method ${method}); only stored entries are supported`);
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + size);
    if (crc32(body) !== crc) throw new Error(`CRC mismatch in ${name}`);
    out.set(name, Buffer.from(body));
    position += 46 + nameLength + extra + comment;
  }
  return out;
}
