export function decodeKey(raw: string): Buffer {
  const trimmed = raw.trim();
  const buffer = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (buffer.length !== 32) throw new Error('FACTORY_SECRET_KEY must decode to 32 bytes');
  return buffer;
}
