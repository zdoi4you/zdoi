/* Малък ZIP архив без компресия – за разширението, без външни пакети. */

const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

/* files: [{ name, data: Buffer }] – имена на латиница */
export function zip(files) {
  const body = [], dir = [];
  let at = 0;
  for (const { name, data } of files) {
    const n = Buffer.from(name), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x21, 8); // версия 2.0; дата 1.1.1980
    h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    body.push(Buffer.from('PK\x03\x04'), h, n, data);
    dir.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), h, tail.subarray(0, 10), tail.subarray(10), n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4); end.writeUInt16LE(files.length, 6); end.writeUInt32LE(d.length, 8); end.writeUInt32LE(at, 12);
  return Buffer.concat([...body, d, Buffer.from('PK\x05\x06'), end]);
}
