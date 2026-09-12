import type { Stroke } from '../src/types/canvas.types.js';

/**
 * Input validation / sanitization helpers and a small in-memory rate limiter
 * for Socket.IO events (express-rate-limit only covers HTTP).
 *
 * All validators are defensive: they assume input is hostile, cap sizes to
 * prevent memory-exhaustion, and never trust client-supplied types.
 */

// ---------------------------------------------------------------------------
// Scalar validation / sanitization
// ---------------------------------------------------------------------------

/** Session ids are opaque tokens; restrict to a safe charset and length. */
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validate + sanitize a client-supplied session id.
 * Returns the trimmed id when valid, otherwise null.
 */
export function sanitizeSessionId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!SESSION_ID_RE.test(trimmed)) return null;
    return trimmed;
}

/** Room ids are server-generated short codes or explicit client room ids; keep them tight. */
const ROOM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isControlCharacter(character: string): boolean {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1F || (codePoint >= 0x7F && codePoint <= 0x9F);
}

export function sanitizeRoomId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!ROOM_ID_RE.test(trimmed)) return null;
    return trimmed;
}

/**
 * Display names are deliberately kept separate from opaque session ids.  They
 * are short, printable labels only; this prevents control characters from
 * breaking lobby UI while still allowing international names and emoji.
 */
export function sanitizeDisplayName(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const name = Array.from(value.normalize('NFKC')).filter((character) => !isControlCharacter(character)).join('').replace(/\s+/g, ' ').trim();
    const length = Array.from(name).length;
    return length >= 1 && length <= 24 ? name : null;
}

/** Opaque identifier used to associate non-persisted preview segments. */
export function sanitizePreviewId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const id = value.trim();
    return PREVIEW_ID_RE.test(id) ? id : null;
}

// ---------------------------------------------------------------------------
// Drawing payload validation
// ---------------------------------------------------------------------------

// Bound the shape of a stroke so a malicious client cannot exhaust memory.
const MAX_POINTS_PER_STROKE = 5_000;
export const MAX_PREVIEW_POINTS = 128;
const MAX_STROKE_WIDTH = 200;
const COLOUR_RE = /^#?[0-9A-Za-z(),.\s%]{1,32}$/; // hex / rgb() / named colours

function isFiniteNumber(n: unknown): n is number {
    return typeof n === 'number' && Number.isFinite(n);
}

/**
 * Validate a client-supplied stroke. Returns a normalized Stroke or null.
 * Coordinates are clamped to finite numbers; the object is rebuilt so no
 * extra/prototype-polluting keys survive.
 */
export function sanitizeStroke(value: unknown): Stroke | null {
    if (typeof value !== 'object' || value === null) return null;
    const s = value as Record<string, unknown>;

    if (s.type !== 'brush' && s.type !== 'eraser') return null;
    if (typeof s.colour !== 'string' || !COLOUR_RE.test(s.colour)) return null;
    if (!isFiniteNumber(s.width) || s.width <= 0 || s.width > MAX_STROKE_WIDTH) return null;
    if (!Array.isArray(s.points) || s.points.length === 0 || s.points.length > MAX_POINTS_PER_STROKE) return null;

    const points: Array<{ x: number; y: number }> = [];
    for (const p of s.points) {
        if (typeof p !== 'object' || p === null) return null;
        const pt = p as Record<string, unknown>;
        if (!isFiniteNumber(pt.x) || !isFiniteNumber(pt.y)) return null;
        if (pt.x < 0 || pt.x > 1000 || pt.y < 0 || pt.y > 750) return null;
        points.push({ x: pt.x, y: pt.y });
    }

    return { type: s.type, colour: s.colour, width: s.width, points };
}

/**
 * A live preview has the same safe drawing primitives as a committed stroke,
 * but a much smaller point cap. Preview data is relayed only and never stored
 * in room history.
 */
export function sanitizePreviewStroke(value: unknown): Stroke | null {
    if (typeof value !== 'object' || value === null) return null;
    const stroke = value as Record<string, unknown>;
    // Check the smaller preview bound before walking or copying a client array.
    // Long strokes are sent as multiple independently-valid delta segments.
    if (!Array.isArray(stroke.points) || stroke.points.length === 0 || stroke.points.length > MAX_PREVIEW_POINTS) return null;
    if (stroke.type !== 'brush' && stroke.type !== 'eraser') return null;
    if (typeof stroke.colour !== 'string' || !COLOUR_RE.test(stroke.colour)) return null;
    if (!isFiniteNumber(stroke.width) || stroke.width <= 0 || stroke.width > MAX_STROKE_WIDTH) return null;

    const points: Array<{ x: number; y: number }> = [];
    for (const point of stroke.points) {
        if (typeof point !== 'object' || point === null) return null;
        const candidate = point as Record<string, unknown>;
        if (!isFiniteNumber(candidate.x) || !isFiniteNumber(candidate.y)) return null;
        if (candidate.x < 0 || candidate.x > 1000 || candidate.y < 0 || candidate.y > 750) return null;
        points.push({ x: candidate.x, y: candidate.y });
    }
    return { type: stroke.type, colour: stroke.colour, width: stroke.width, points };
}

// ---------------------------------------------------------------------------
// In-memory Socket.IO rate limiter (token bucket per socket + event)
// ---------------------------------------------------------------------------

interface Bucket {
    tokens: number;
    updatedAt: number;
}

export interface RateLimitRule {
    /** Sustained requests allowed per second. */
    ratePerSec: number;
    /** Maximum burst (bucket capacity). */
    burst: number;
}

export class SocketRateLimiter {
    private buckets = new Map<string, Bucket>();

    constructor(private readonly rules: Record<string, RateLimitRule>) {}

    /**
     * Returns true if the event is allowed, false if it should be dropped.
     * Unknown events fall back to a conservative default rule.
     */
    allow(socketId: string, event: string): boolean {
        const rule = this.rules[event] ?? this.rules.default;
        if (!rule) return true;

        const key = `${socketId}:${event}`;
        const now = Date.now();
        const bucket = this.buckets.get(key) ?? { tokens: rule.burst, updatedAt: now };

        // Refill based on elapsed time.
        const elapsedSec = (now - bucket.updatedAt) / 1000;
        bucket.tokens = Math.min(rule.burst, bucket.tokens + elapsedSec * rule.ratePerSec);
        bucket.updatedAt = now;

        if (bucket.tokens < 1) {
            this.buckets.set(key, bucket);
            return false;
        }

        bucket.tokens -= 1;
        this.buckets.set(key, bucket);
        return true;
    }

    /** Drop all buckets for a disconnected socket to avoid unbounded growth. */
    clear(socketId: string): void {
        for (const key of this.buckets.keys()) {
            if (key.startsWith(`${socketId}:`)) this.buckets.delete(key);
        }
    }
}
