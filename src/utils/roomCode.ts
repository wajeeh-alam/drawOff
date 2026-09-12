/** Human-readable room code without changing any server-significant characters. */
export function formatRoomCode(roomId: string): string {
  const code = roomId.replace(/^game_/i, '');
  // Space-group only short, separator-free codes. UUIDs and externally supplied
  // IDs stay complete so the displayed value can always be typed back in.
  return /^[a-z0-9]{5,12}$/i.test(code) ? code.replace(/(.{4})/g, '$1 ').trim() : code;
}

/** Convert a displayed/manual code back to the opaque server room identifier. */
export function normaliseRoomId(code: string): string {
  const compact = code.trim().replace(/\s+/g, '');
  if (/^game_/i.test(compact)) return `game_${compact.slice(5)}`;
  return `game_${compact}`;
}

export function isValidRoomCode(code: string): boolean {
  const roomId = normaliseRoomId(code);
  return /^[A-Za-z0-9_-]{6,64}$/.test(roomId);
}
