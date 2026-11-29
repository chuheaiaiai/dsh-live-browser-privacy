/** Bounded PNG structure/dimension/CRC check, not proof of compositor freshness. */
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
function crc(bytes) {
  let c = 0xffffffff;
  for (const value of bytes) c = table[(c ^ value) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const bad = () => {
  throw new Error('宿主原生截图PNG结构、尺寸或校验无效；未保存图片');
};
export function validateNativePng(captured) {
  const text = captured?.dataUrl;
  if (
    typeof text !== 'string' ||
    text.length > 8 * 1024 * 1024 ||
    !text.startsWith('data:image/png;base64,')
  ) return bad();
  const encoded = text.slice(22);
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return bad();
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.length < 57 ||
    bytes.length > 5 * 1024 * 1024 ||
    bytes.toString('base64') !== encoded ||
    !bytes.subarray(0, 8).equals(signature)
  ) return bad();
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return bad();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384 ||
    width * height > 64 * 1024 * 1024 ||
    captured.width !== width ||
    captured.height !== height
  ) return bad();
  const depth = bytes[24];
  const color = bytes[25];
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!depths[color]?.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) return bad();
  let offset = 8;
  let count = 0;
  let hasData = false;
  let ended = false;
  while (offset + 12 <= bytes.length) {
    if (++count > 4096) return bad();
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return bad();
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      (offset !== 8 && type === 'IHDR') ||
      crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    ) return bad();
    if (type === 'IDAT' && length > 0) hasData = true;
    if (type === 'IEND') {
      if (length !== 0) return bad();
      ended = true;
      offset = end;
      break;
    }
    offset = end;
  }
  if (!ended || !hasData || offset !== bytes.length) return bad();
  return { width, height, bytes: bytes.length };
}
