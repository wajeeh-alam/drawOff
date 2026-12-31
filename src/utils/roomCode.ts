/** Human-readable room code without changing any server-significant characters. */
export function formatRoomCode(roomId: string): string {
  const code = roomId.replace(/^game_/i, '');
  // Space-group only short, separator-free codes. UUIDs and externally supplied
  // IDs stay complete so the displayed value can always be typed back in.
  if (/^[a-z0-9]{6}$/i.test(code)) return `${code.slice(0, 3)} ${code.slice(3)}`;
  return /^[a-z0-9]{5,12}$/i.test(code) ? code.replace(/(.{4})/g, '$1 ').trim() : code;
}

/** Convert a displayed/manual code back to the opaque server room identifier. */
export function normaliseRoomId(code: string): string {
  const compact = code.trim().replace(/\s+/g, '');
  const bare = compact.replace(/^game_/i, '');
  // Short codes only ever contain capitals, however they were typed.
  return `game_${/^[a-z0-9]{4,8}$/i.test(bare) ? bare.toUpperCase() : bare}`;
}

export function isValidRoomCode(code: string): boolean {
  const roomId = normaliseRoomId(code);
  return /^[A-Za-z0-9_-]{6,64}$/.test(roomId);
}

// No 0/O, 1/I/L: codes get read aloud. The server uses the same alphabet.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newRoomId = () => `game_${Array.from(crypto.getRandomValues(new Uint32Array(6)), value => ALPHABET[value % ALPHABET.length]).join('')}`;
