// A zip file without compression: enough for a report and its JPEG pictures.

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  const retval = (c ^ 0xffffffff) >>> 0;
  return retval;
}

// files: [{ name, blob }]; names must be ASCII.
export async function zip(files) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const { name, blob } of files) {
    const data = new Uint8Array(await blob.arrayBuffer());
    const path = new TextEncoder().encode(name);
    const common = new DataView(new ArrayBuffer(26)); // the fields both headers share
    common.setUint16(0, 20, true);
    common.setUint16(8, 0x21, true); // 1980-01-01, zip's earliest date
    common.setUint32(10, crc32(data), true);
    common.setUint32(14, data.length, true);
    common.setUint32(18, data.length, true);
    common.setUint16(22, path.length, true);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, offset, true);
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), common, path, data);
    directory.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common, tail, path);
    offset += 30 + path.length + data.length;
  }
  const size = directory.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const retval = new Blob([...parts, ...directory, end], { type: "application/zip" });
  return retval;
}
