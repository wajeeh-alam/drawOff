import express from 'express';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { randomInt, randomUUID } from 'node:crypto';
import type { Stroke } from '../src/types/canvas.types.js';
import { db, initDb } from './db.js';
import { adminEnabled, getChannels, isAdmin, recordRound, recordVisit } from './channels.js';
import { logSecurityEvent } from './logger.js';
import { pickRoom, START_RATING, type Outcome } from './elo.js';
import { getLeaderboard, getRating, hashPlayerKey, recordMatch, type RatedArtist, type RatingChange } from './rating.js';
import type { Marks } from '../src/solo/words.js';
import { aiJudgeAvailable, judgeDrawings, validateImage, type ScoreResult } from './scoring.js';
import { duelsRouter, initDuelsDb } from './duels.js';
import { RoundRecorder, captureEnabled, initReelsDb, listCaptures, reelsTokenMatches, saveCapture } from './reels.js';
import {
    SocketRateLimiter,
    sanitizeRoomId,
    sanitizeSessionId,
    sanitizeStroke,
    sanitizeDisplayName,
    sanitizePreviewId,
    sanitizePreviewStroke,
} from './security.js';

const PORT = Number(process.env.PORT ?? 5174);

// Allow-list of origins permitted to call the API / connect over websockets.
// Override in production via CORS_ORIGIN (comma-separated).
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

const app = express();

// Trust the first proxy hop so rate limiting keys off the real client IP
// when running behind a reverse proxy / load balancer.
app.set('trust proxy', 1);

// Railway puts a CDN in front of its own proxy, so the last forwarded hop is a
// CDN node that many visitors share. Its edge names the real client instead.
if (process.env.RAILWAY_ENVIRONMENT_NAME) {
    app.use((req, _res, next) => {
        const client = req.get('x-real-ip')?.trim();
        if (client && isIP(client)) req.headers['x-forwarded-for'] = client;
        next();
    });
}

// Security headers (CSP, HSTS, no-sniff, frameguard, etc.).
app.use(helmet());

// Lock CORS down to the known frontend origin(s) instead of allowing all.
app.use(
    cors({
        origin: ALLOWED_ORIGINS,
        methods: ['GET', 'POST'],
    })
);

// Cap request body size to blunt memory-exhaustion / payload-flood attacks.
// Mounted after the rate limiter below; it parses its own, larger bodies.
const siteJson = express.json({ limit: '16kb' });
app.use((req, res, next) => req.path.startsWith('/api/duels') ? next() : siteJson(req, res, next));

// Global HTTP rate limiter applied to every API route.
const apiLimiter = rateLimit({
    windowMs: 60_000, // 1 minute
    limit: 120, // 120 requests / minute / IP
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
        logSecurityEvent({
            event: 'http_rate_limit',
            severity: 'warn',
            source: req.ip,
            details: { method: req.method, path: req.originalUrl },
        });
        res.status(429).json({ ok: false, error: 'too many requests' });
    },
});
app.use('/api', apiLimiter);
app.use(duelsRouter);

const server = createServer(app);
const io = new Server(server, {
    cors: {
        origin: ALLOWED_ORIGINS,
        methods: ['GET', 'POST'],
    },
    // Canvas snapshots are capped at 5 MB after decoding. Base64 overhead
    // requires a slightly larger transport ceiling.
    maxHttpBufferSize: 6 * 1024 * 1024,
});

// Per-socket event rate limits (token bucket). "draw" is high-frequency during
// a round, so it gets a generous allowance; lobby/control events are strict.
const socketLimiter = new SocketRateLimiter({
    join_room: { ratePerSec: 2, burst: 5 },
    find_match: { ratePerSec: 2, burst: 5 },
    start_round: { ratePerSec: 1, burst: 3 },
    artist_done: { ratePerSec: 2, burst: 5 },
    react: { ratePerSec: 3, burst: 6 },
    cast_vote: { ratePerSec: 5, burst: 10 },
    draw: { ratePerSec: 120, burst: 240 },
    submit_drawing: { ratePerSec: 2, burst: 4 },
    draw_preview: { ratePerSec: 60, burst: 120 },
    draw_partial: { ratePerSec: 60, burst: 120 },
    undo: { ratePerSec: 10, burst: 20 },
    redo: { ratePerSec: 10, burst: 20 },
    default: { ratePerSec: 20, burst: 40 },
});

/**
 * Guard a socket event: enforces the rate limit and logs abuse.
 * Returns true when the handler should proceed.
 */
function allowSocketEvent(socket: Socket, event: string): boolean {
    if (socketLimiter.allow(socket.id, event)) return true;
    logSecurityEvent({
        event: 'socket_rate_limit',
        severity: 'warn',
        source: socket.id,
        details: { socketEvent: event, address: socket.handshake.address },
    });
    return false;
}

const ROOM_CAPACITY = 8;
function durationFromEnv(name: string, fallback: number): number {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 && raw <= 24 * 60 * 60_000 ? raw : fallback;
}
const ROUND_DURATION_MS = durationFromEnv('ROUND_DURATION_MS', process.env.NODE_ENV === 'test' ? 1500 : 60_000);
const RESULT_DISPLAY_MS = durationFromEnv('RESULT_DISPLAY_MS', process.env.NODE_ENV === 'test' ? 500 : 16_000);
const AI_SCORING_WINDOW_MS = durationFromEnv('AI_SCORING_WINDOW_MS', process.env.NODE_ENV === 'test' ? 100 : 10_000);
const AI_VOTER_KEY = '__ai__:system';
type RoomRole = 'left' | 'right' | 'judge';
type RoundPhase = 'lobby' | 'drawing' | 'voting' | 'scoring' | 'results';
type RoomSource = 'matchmaking' | 'explicit';
type RoomVisibility = 'public' | 'private';
const PROMPTS = [
    'Bunny', 'Birthday Cake', 'Bear', 'Bird', 'Galaxy', 'Sunflower', 'A robot on holiday', 'A castle in the clouds',
    'A lighthouse by the sea', 'A cozy treehouse', 'A puppy with a balloon', 'A rainbow over a meadow',
    'A penguin with a backpack', 'A rocket headed to the moon', 'A dragon guarding a garden', 'A tiny boat on a pond',
    'A picnic under a big tree', 'A friendly space station', 'A snowman in a scarf', 'A hot-air balloon parade',
];
/**
 * Longer window for rounds only the AI can decide: it covers one timed-out
 * request plus its retry. The round still ends as soon as both scores arrive.
 */
/** How long the first drawing waits for the second, so that one request can compare them. */
const JUDGE_WAIT_MS = 2_500;
const AI_ONLY_SCORING_WINDOW_MS = durationFromEnv('AI_ONLY_SCORING_WINDOW_MS', 24_000);
const VOTING_DURATION_MS = durationFromEnv('VOTING_DURATION_MS', process.env.NODE_ENV === 'test' ? 1000 : 15_000);
const RECONNECT_MS = durationFromEnv('RECONNECT_MS', 60_000);
/** The word is shown for this long before anyone can draw. */
const COUNTDOWN_MS = durationFromEnv('COUNTDOWN_MS', process.env.NODE_ENV === 'test' ? 0 : 3_500);
/** An artist who drops out mid-round has this long to return before the round is cancelled. */
const ARTIST_HOLD_MS = durationFromEnv('ARTIST_HOLD_MS', process.env.NODE_ENV === 'test' ? 0 : 20_000);
/** Once every judge has voted, they get this long to change their mind. */
const VOTE_SETTLE_MS = durationFromEnv('VOTE_SETTLE_MS', process.env.NODE_ENV === 'test' ? 0 : 3_000);
/** Public rooms start by themselves this long after they are ready. */
const AUTO_START_MS = durationFromEnv('AUTO_START_MS', process.env.NODE_ENV === 'test' ? 0 : 10_000);
const identities = new Map<string, string>();
const reservations = new Map<string, ReturnType<typeof setTimeout>>();
type Vote = 'left' | 'right';

interface RoomMember {
    playerId: string;
    role: RoomRole;
    displayName: string;
    score: number;
    joinedAt: number;
    /** Hashed player key. Never sent to clients. */
    ratingKey: string | null;
    /** Playing a ghost duel while waiting. */
    warmingUp?: boolean;
    /** Null until loaded, and always null in private rooms, which are unrated. */
    rating: number | null;
}

interface RatedRound { matchId: string; left: RatedArtist; right: RatedArtist }

interface RoomState {
    prompt: string | null;
    lastPromptIndex: number | null;
    result: {
        winner: Vote | 'tie'; leftVotes: number; rightVotes: number; displayUntil: number;
        roundNumber?: number; leftArtist?: { playerId: string; displayName: string } | null;
        rightArtist?: { playerId: string; displayName: string } | null;
        scores?: Array<{ playerId: string; displayName: string; score: number }>;
        leftScore?: number; rightScore?: number;
        leftReasoning?: string | null; rightReasoning?: string | null;
        leftMarks?: Marks | null; rightMarks?: Marks | null;
        aiError?: string | null;
        rated?: boolean;
        /** False when nobody voted and the AI could not compare the drawings. */
        judged?: boolean;
        /** Set when the round ended because this artist walked out. */
        leftBy?: string;
        /** An artist never drew, so ratings stay put. */
        blank?: boolean;
        ratings?: RatingChange[];
    } | null;
    /** Set while a round that can change ratings is in progress. */
    ratedRound: RatedRound | null;
    members: Map<string, RoomMember>;
    rotationQueue: string[];
    lastRoundArtists: string[];
    hostId: string | null;
    nextMemberNumber: number;
    source: RoomSource;
    visibility: RoomVisibility;
    historyLeft: Stroke[];
    historyRight: Stroke[];
    indexLeft: number;
    indexRight: number;
    phase: RoundPhase;
    roundNumber: number;
    roundEndsAt: number | null;
    /** Drawing opens here, after the countdown. */
    roundStartsAt: number;
    /** Set while a public room is about to start on its own. */
    autoStartAt: number | null;
    autoStartTimer: NodeJS.Timeout | undefined;
    /** False after a round in which an artist never drew, so idle rooms stop. */
    lively: boolean;
    settling: boolean;
    /** How long the last drawing phase really took. */
    drewForMs: number;
    /** Artists who have put their pens down early. */
    done: Set<string>;
    /** Artists who want the next round while the result is still showing. */
    onward: Set<string>;
    streak: { playerId: string; count: number } | null;
    votes: Map<string, Vote>;
    drawingSnapshots: Record<Vote, string | null>;
    aiScores: Record<Vote, ScoreResult | null>;
    scoringActive: boolean;
    hasStarted: boolean;
    /** Logs the current round for the reel studio. */
    recorder: RoundRecorder | null;
    endTimer: NodeJS.Timeout | undefined;
    tickTimer: NodeJS.Timeout | undefined;
    scoringTimer: NodeJS.Timeout | undefined;
    judgeTimer: NodeJS.Timeout | undefined;
    /** The round the AI has already been asked about. */
    judgedRound: number;
}

const rooms = new Map<string, RoomState>();
const socketRooms = new Map<string, string>();

// Keep generated matchmaking codes short and easy to read aloud/type. Omit
// characters that are commonly confused (0/O and 1/I) from the alphabet.
const MATCH_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MATCH_CODE_LENGTH = 6;

function nextMatchmakingRoomId(): string {
    let roomId: string;
    do {
        roomId = `game_${Array.from({ length: MATCH_CODE_LENGTH }, () => MATCH_CODE_ALPHABET[randomInt(MATCH_CODE_ALPHABET.length)]).join('')}`;
    } while (rooms.has(roomId));
    return roomId;
}

// Socket.IO handlers may be async and adapters can make room operations async.
// Serialising admission keeps "find a room" and "reserve its final slot" atomic.
let admissionQueue = Promise.resolve();
function withAdmissionLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = admissionQueue.then(operation, operation);
    admissionQueue = result.then(() => undefined, () => undefined);
    return result;
}

function createRoom(roomId: string | undefined = undefined, source: RoomSource = 'explicit'): [string, RoomState] {
    const finalRoomId = roomId ?? (source === 'matchmaking' ? nextMatchmakingRoomId() : `game_${randomUUID()}`);
    const room: RoomState = {
        prompt: null,
        lastPromptIndex: null,
        result: null,
        ratedRound: null,
        members: new Map(),
        rotationQueue: [],
        lastRoundArtists: [],
        hostId: null,
        nextMemberNumber: 1,
        source,
        visibility: source === 'matchmaking' ? 'public' : 'private',
        historyLeft: [],
        historyRight: [],
        indexLeft: -1,
        indexRight: -1,
        phase: 'lobby',
        roundNumber: 0,
        roundEndsAt: null,
        roundStartsAt: 0,
        autoStartAt: null,
        autoStartTimer: undefined,
        lively: true,
        settling: false,
        drewForMs: ROUND_DURATION_MS,
        done: new Set(),
        onward: new Set(),
        streak: null,
        votes: new Map(),
        drawingSnapshots: { left: null, right: null },
        aiScores: { left: null, right: null },
        scoringActive: false,
        hasStarted: false,
        recorder: null,
        endTimer: undefined,
        tickTimer: undefined,
        scoringTimer: undefined,
        judgeTimer: undefined,
        judgedRound: 0,
    };
    rooms.set(finalRoomId, room);
    return [finalRoomId, room];
}

function roleForRoom(room: RoomState): RoomRole {
    const roles = [...room.members.values()].map((member) => member.role);
    if (!roles.includes('left')) return 'left';
    if (!roles.includes('right')) return 'right';
    return 'judge';
}

function connected(socketId: string): boolean {
    return io.sockets.sockets.get(socketId)?.connected === true;
}

function connectedMembers(room: RoomState): Array<[string, RoomMember]> {
    return [...room.members].filter(([socketId]) => connected(socketId));
}

function connectedRoleCount(room: RoomState, role: RoomRole): number {
    return connectedMembers(room).filter(([, member]) => member.role === role).length;
}

function eligibleVoters(room: RoomState): number {
    return connectedRoleCount(room, 'judge');
}

function nextPrompt(room: RoomState): string {
    const previous = room.lastPromptIndex;
    const offset = previous === null ? randomInt(PROMPTS.length) : randomInt(PROMPTS.length - 1);
    const index = previous === null || offset >= previous ? offset + (previous === null ? 0 : 1) : offset;
    room.lastPromptIndex = index;
    return PROMPTS[index]!;
}

function transferHost(room: RoomState): boolean {
    if (room.hostId && connected(room.hostId)) return false;
    const replacement = connectedMembers(room)[0]?.[0] ?? null;
    if (room.hostId === replacement) return false;
    room.hostId = replacement;
    return true;
}

function queuedMembers(room: RoomState, connectedOnly = false): Array<[string, RoomMember]> {
    const byPlayerId = new Map([...room.members].map(([socketId, member]) => [member.playerId, [socketId, member] as [string, RoomMember]]));
    return room.rotationQueue.flatMap((playerId) => {
        const member = byPlayerId.get(playerId);
        return member && (!connectedOnly || connected(member[0])) ? [member] : [];
    });
}

/** Fill open artist seats with connected judges, in their stable join order. */
function promoteJudges(room: RoomState, changedMembers = new Set<string>()): boolean {
    if (room.phase !== 'lobby') return false;
    let changed = false;
    for (const side of ['left', 'right'] as const) {
        if ([...room.members.values()].some((member) => member.role === side)) continue;
        const judge = queuedMembers(room, true).find(([, member]) => member.role === 'judge');
        if (!judge) continue;
        judge[1].role = side;
        changedMembers.add(judge[0]);
        changed = true;
    }
    return changed;
}

/**
 * Release disconnected artist seats while staying in the lobby. The former
 * artist remains as an offline judge reservation, so a reconnect can safely
 * return as a judge after another player takes the seat.
 */
function reconcileLobbyRoles(room: RoomState, changedMembers = new Set<string>()): Set<string> {
    if (room.phase !== 'lobby') return changedMembers;
    for (const side of ['left', 'right'] as const) {
        const artist = [...room.members].find(([, member]) => member.role === side);
        if (!artist || connected(artist[0])) continue;
        artist[1].role = 'judge';
        changedMembers.add(artist[0]);
    }
    promoteJudges(room, changedMembers);
    return changedMembers;
}

function emitRoleAssignments(roomId: string, room: RoomState, changedMembers: Set<string>) {
    for (const socketId of changedMembers) {
        const member = room.members.get(socketId);
        const socket = io.sockets.sockets.get(socketId);
        if (member && socket?.connected) emitAssignment(socket, roomId, member.role, room);
    }
    emitVoteStatus(roomId, room);
}

function scoreSnapshot(room: RoomState) {
    return room.rotationQueue.flatMap((playerId) => {
        const member = [...room.members.values()].find((candidate) => candidate.playerId === playerId);
        return member ? [{ playerId, displayName: member.displayName, score: member.score }] : [];
    });
}

function rotateArtists(room: RoomState): Set<string> {
    const changedMembers = new Set<string>();
    if (!room.hasStarted || room.phase !== 'lobby') return changedMembers;
    const completedArtists = (room.lastRoundArtists.length > 0 ? room.lastRoundArtists : [...room.members].filter(([, member]) => member.role === 'left' || member.role === 'right').map(([, member]) => member.playerId)).filter((playerId) => [...room.members.values()].some((member) => member.playerId === playerId));
    room.rotationQueue = room.rotationQueue.filter((playerId) => !completedArtists.includes(playerId)).concat(completedArtists);
    const selected = queuedMembers(room, true).slice(0, 2);
    if (selected.length < 2) return changedMembers;
    const leftPlayerId = selected[0]![1].playerId;
    const rightPlayerId = selected[1]![1].playerId;
    for (const [socketId, member] of room.members) {
        const nextRole: RoomRole = leftPlayerId === member.playerId ? 'left' : rightPlayerId === member.playerId ? 'right' : 'judge';
        if (member.role !== nextRole) {
            member.role = nextRole;
            if (connected(socketId)) changedMembers.add(socketId);
        }
    }
    return changedMembers;
}

function roomRating(room: RoomState): number {
    const ratings = [...room.members.values()].map((member) => member.rating ?? START_RATING);
    return ratings.length ? ratings.reduce((sum, value) => sum + value, 0) / ratings.length : START_RATING;
}

/** Public rounds are rated when both artists have distinct player keys. */
function ratedRoundFor(room: RoomState): RatedRound | null {
    if (room.visibility !== 'public') return null;
    const artist = (side: Vote): RatedArtist | null => {
        const member = [...room.members.values()].find((candidate) => candidate.role === side);
        return member?.ratingKey ? { key: member.ratingKey, playerId: member.playerId, displayName: member.displayName } : null;
    };
    const [left, right] = [artist('left'), artist('right')];
    return left && right && left.key !== right.key ? { matchId: randomUUID(), left, right } : null;
}

/** Store the outcome and announce it. A database failure never blocks play. */
function settleRating(roomId: string, room: RoomState, outcome: Outcome, forfeit = false) {
    const round = room.ratedRound;
    if (!round) return;
    room.ratedRound = null;
    const result = room.result;
    recordMatch(round.matchId, round.left, round.right, outcome).then((ratings) => {
        for (const change of ratings) {
            const member = [...room.members.values()].find((candidate) => candidate.playerId === change.playerId);
            if (member) member.rating = change.rating;
        }
        if (result) result.ratings = ratings;
        if (rooms.get(roomId) !== room) return;
        io.to(roomId).emit('rating_update', { roundNumber: room.roundNumber, forfeit, ratings });
        emitLobbySnapshot(roomId, room);
    }).catch((error: unknown) => {
        console.error('Failed to record rating:', error instanceof Error ? error.message : error);
    });
}

function loadRating(roomId: string, room: RoomState, member: RoomMember) {
    if (room.visibility !== 'public' || !member.ratingKey) return;
    getRating(member.ratingKey).then(({ rating }) => {
        if (member.rating !== null || rooms.get(roomId) !== room) return;
        const current = [...room.members.values()].find((candidate) => candidate.playerId === member.playerId);
        if (!current || current.rating !== null) return;
        current.rating = rating;
        emitLobbySnapshot(roomId, room);
    }).catch((error: unknown) => {
        console.error('Failed to load rating:', error instanceof Error ? error.message : error);
    });
}

function clearRoundTimers(room: RoomState) {
    if (room.endTimer) clearTimeout(room.endTimer);
    if (room.tickTimer) clearInterval(room.tickTimer);
    if (room.scoringTimer) clearTimeout(room.scoringTimer);
    if (room.judgeTimer) clearTimeout(room.judgeTimer);
    clearTimeout(room.autoStartTimer);
    room.autoStartAt = null;
    room.settling = false;
    room.done.clear();
    room.onward.clear();
    room.endTimer = undefined;
    room.tickTimer = undefined;
    room.scoringTimer = undefined;
    room.judgeTimer = undefined;
}

function emitRoomState(roomId: string, room: RoomState) {
    io.to(roomId).emit('room_state', {
        left: { history: room.historyLeft, index: room.indexLeft },
        right: { history: room.historyRight, index: room.indexRight },
    });
}

function roomSnapshot(roomId: string, room: RoomState) {
    const participants = [...room.members].map(([id, member]) => ({
        id,
        playerId: member.playerId,
        displayName: member.displayName,
        role: member.role,
        score: member.score,
        rating: member.rating,
        warmingUp: member.warmingUp === true,
        connected: connected(id),
        isHost: room.hostId === id,
    }));
    return {
        roomId,
        capacity: ROOM_CAPACITY,
        aiJudge: aiJudgeAvailable,
        source: room.source,
        visibility: room.visibility,
        memberCount: participants.length,
        connectedCount: participants.filter((participant) => participant.connected).length,
        hostId: room.hostId,
        roundNumber: room.roundNumber,
        scores: scoreSnapshot(room),
        autoStartAt: room.autoStartAt,
        streak: room.streak,
        done: [...room.done],
        onward: [...room.onward],
        participants,
    };
}

/** True when a round could start right now. */
function readyToStart(room: RoomState): boolean {
    return room.phase === 'lobby' && connectedRoleCount(room, 'left') === 1 && connectedRoleCount(room, 'right') === 1
        && (eligibleVoters(room) > 0 || aiJudgeAvailable);
}

/** Strangers should not have to wait for a host who is not looking. */
function planAutoStart(roomId: string, room: RoomState) {
    const wanted = AUTO_START_MS > 0 && room.visibility === 'public' && room.lively && readyToStart(room);
    if (wanted === (room.autoStartAt !== null)) return;
    clearTimeout(room.autoStartTimer);
    room.autoStartAt = wanted ? Date.now() + AUTO_START_MS : null;
    if (wanted) room.autoStartTimer = setTimeout(() => {
        room.autoStartAt = null;
        if (rooms.get(roomId) === room && readyToStart(room)) startRound(roomId, room);
    }, AUTO_START_MS);
}

function emitLobbySnapshot(roomId: string, room: RoomState) {
    planAutoStart(roomId, room);
    const snapshot = roomSnapshot(roomId, room);
    // lobby_state is a friendly alias for consumers that only care about seats.
    io.to(roomId).emit('room_snapshot', snapshot);
    io.to(roomId).emit('lobby_state', snapshot);
    io.to(roomId).emit('room_members', snapshot);
}

function voteStatus(room: RoomState) {
    const connectedVotes = [...room.votes].filter(([socketId]) => {
        const member = room.members.get(socketId);
        return member?.role === 'judge' && connected(socketId);
    }).length;
    return { votesCast: room.votes.has(AI_VOTER_KEY) ? room.votes.size - 1 : room.votes.size, connectedVotes, eligibleVoters: eligibleVoters(room) };
}

function voteTally(room: RoomState) {
    let leftVotes = 0;
    let rightVotes = 0;
    for (const [voter, vote] of room.votes) {
        if (voter === AI_VOTER_KEY) continue;
        if (vote === 'left') leftVotes += 1;
        else rightVotes += 1;
    }
    return { leftVotes, rightVotes };
}

function emitVoteStatus(roomId: string, room: RoomState) {
    io.to(roomId).emit('vote_status', voteStatus(room));
    io.to(roomId).emit('vote_tally', voteTally(room));
}

function emitRoundStatus(roomId: string, room: RoomState) {
    io.to(roomId).emit('round_status', {
        phase: room.phase,
        startsAt: room.roundStartsAt,
        endsAt: room.roundEndsAt,
        hasStarted: room.hasStarted,
        prompt: room.prompt,
        result: room.result,
        roundNumber: room.roundNumber,
        scores: scoreSnapshot(room),
    });
}

function describeAiError(room: RoomState): string | null {
    const failures: string[] = [];
    for (const side of ['left', 'right'] as const) {
        const result = room.aiScores[side];
        if (!result) failures.push(`${side}: ${room.drawingSnapshots[side] ? 'not_scored' : 'no_submission'}`);
        else if (result.error) failures.push(`${side}: ${result.error}`);
    }
    return failures.length ? failures.join(', ') : null;
}

/** Runs once per round: with both drawings, or with one if the other never arrives. */
async function judgeRound(roomId: string, room: RoomState) {
    if (room.judgeTimer) clearTimeout(room.judgeTimer);
    room.judgeTimer = undefined;
    const round = room.roundNumber;
    if (room.judgedRound === round) return;
    room.judgedRound = round;
    const scores = await judgeDrawings({ promptText: room.prompt ?? '', images: { ...room.drawingSnapshots }, roomId });
    if (rooms.get(roomId) !== room || !room.scoringActive || room.roundNumber !== round) return;
    room.aiScores = scores;
    finishRound(roomId, room);
}

/**
 * A missing drawing is worth 0, but a failed request says nothing about the
 * drawing. The AI abstains then, so an outage never costs a player the round.
 */
function aiCanCompare(room: RoomState): boolean {
    const sides = ['left', 'right'] as const;
    return sides.some((side) => room.aiScores[side])
        && sides.every((side) => room.drawingSnapshots[side] === null || room.aiScores[side]?.error === null);
}

function beginScoring(roomId: string, room: RoomState) {
    if ((room.phase !== 'voting' && room.phase !== 'drawing') || room.scoringActive) return;
    const windowMs = aiJudgeAvailable && eligibleVoters(room) === 0 ? AI_ONLY_SCORING_WINDOW_MS : AI_SCORING_WINDOW_MS;
    clearRoundTimers(room);
    room.phase = 'scoring';
    room.scoringActive = true;
    room.roundEndsAt = Date.now() + windowMs;
    emitRoundStatus(roomId, room);
    io.to(roomId).emit('request_drawings', { room: roomId, deadline: room.roundEndsAt });
    room.scoringTimer = setTimeout(() => finishRound(roomId, room), windowMs);
}

/** Saves the finished round for the reel studio. Never blocks the game. */
function captureRound(roomId: string, room: RoomState) {
    const recorder = room.recorder;
    const result = room.result;
    room.recorder = null;
    if (!recorder || !result || !room.prompt) return;
    saveCapture({
        version: 1,
        id: randomUUID(),
        createdAt: Date.now(),
        visibility: room.visibility,
        roundNumber: room.roundNumber,
        prompt: room.prompt,
        drawingMs: ROUND_DURATION_MS,
        votingMs: VOTING_DURATION_MS,
        votingStartsAt: room.drewForMs,
        left: { name: result.leftArtist?.displayName ?? 'Left' },
        right: { name: result.rightArtist?.displayName ?? 'Right' },
        events: recorder.events,
        votes: recorder.votes,
        result: {
            winner: result.winner,
            // People only: the AI's verdict is in the scores below.
            leftVotes: voteTally(room).leftVotes,
            rightVotes: voteTally(room).rightVotes,
            leftScore: room.aiScores.left && !room.aiScores.left.error ? room.aiScores.left.score : null,
            rightScore: room.aiScores.right && !room.aiScores.right.error ? room.aiScores.right.score : null,
            leftReasoning: result.leftReasoning ?? null,
            rightReasoning: result.rightReasoning ?? null,
            leftMarks: result.leftMarks ?? null,
            rightMarks: result.rightMarks ?? null,
        },
    }).catch((error: unknown) => {
        console.error(`Failed to save round capture for ${roomId}:`, error instanceof Error ? error.message : error);
    });
}

function finishRound(roomId: string, room: RoomState) {
    if (room.phase !== 'scoring') return;
    clearRoundTimers(room);
    room.scoringActive = false;
    room.phase = 'results';
    room.roundEndsAt = null;

    const leftScore = room.aiScores.left?.score ?? 0;
    const rightScore = room.aiScores.right?.score ?? 0;
    const aiVerdict = aiCanCompare(room);
    const aiPick: Vote | 'tie' = !aiVerdict || leftScore === rightScore ? 'tie' : leftScore > rightScore ? 'left' : 'right';
    if (aiPick !== 'tie') room.votes.set(AI_VOTER_KEY, aiPick);

    let leftVotes = 0;
    let rightVotes = 0;
    for (const vote of room.votes.values()) {
        if (vote === 'left') leftVotes += 1;
        else rightVotes += 1;
    }
    // The AI is one vote. If it only draws level with the judges, the judges win:
    // otherwise a lone judge who disagrees with it could never decide anything.
    const judges = voteTally(room);
    const judgesPick: Vote | 'tie' = judges.leftVotes === judges.rightVotes ? 'tie' : judges.leftVotes > judges.rightVotes ? 'left' : 'right';
    const winner: Vote | 'tie' = leftVotes !== rightVotes
        ? leftVotes > rightVotes ? 'left' : 'right'
        : judgesPick !== 'tie' ? judgesPick : aiPick;
    const leftArtist = [...room.members.values()].find((member) => member.role === 'left');
    const rightArtist = [...room.members.values()].find((member) => member.role === 'right');
    const winningArtist = winner === 'left' ? leftArtist : winner === 'right' ? rightArtist : undefined;
    if (winningArtist) {
        winningArtist.score += 1;
        room.streak = { playerId: winningArtist.playerId, count: room.streak?.playerId === winningArtist.playerId ? room.streak.count + 1 : 1 };
    }
    room.lastRoundArtists = [leftArtist?.playerId, rightArtist?.playerId].filter((playerId): playerId is string => Boolean(playerId));
    const displayUntil = Date.now() + RESULT_DISPLAY_MS;
    const judged = aiVerdict || room.votes.size > 0;
    // A blank canvas is not a match: it can lose the round, but never move a rating.
    const bothDrew = room.indexLeft >= 0 && room.indexRight >= 0;
    room.lively = bothDrew;
    room.result = {
        winner, leftVotes, rightVotes, displayUntil,
        roundNumber: room.roundNumber,
        leftArtist: leftArtist ? { playerId: leftArtist.playerId, displayName: leftArtist.displayName } : null,
        rightArtist: rightArtist ? { playerId: rightArtist.playerId, displayName: rightArtist.displayName } : null,
        scores: scoreSnapshot(room),
        leftScore,
        rightScore,
        leftReasoning: room.aiScores.left?.reasoning ?? null,
        rightReasoning: room.aiScores.right?.reasoning ?? null,
        leftMarks: room.aiScores.left?.marks ?? null,
        rightMarks: room.aiScores.right?.marks ?? null,
        aiError: describeAiError(room),
        judged,
        rated: room.ratedRound !== null && judged && bothDrew,
        blank: !bothDrew,
    };
    room.roundEndsAt = displayUntil;
    io.to(roomId).emit('round_ended', room.result);
    // Idle artists and judges who never voted did not play.
    recordRound(room.ratedRound?.matchId ?? randomUUID(), [...room.members].flatMap(([socketId, member]) => {
        const played = member.role === 'judge' ? room.votes.has(socketId)
            : (member.role === 'left' ? room.historyLeft : room.historyRight).length > 0;
        return played && member.ratingKey ? [{ visitor: member.ratingKey, role: member.role }] : [];
    }));
    captureRound(roomId, room);
    if (room.result.rated) settleRating(roomId, room, winner);
    room.ratedRound = null;
    // Keep standings canonical during the reveal without mutating roles.
    emitLobbySnapshot(roomId, room);

    room.endTimer = setTimeout(() => closeResults(roomId, room), RESULT_DISPLAY_MS);
}

/** Back to the lobby with new artists, when the reveal ends or the host moves on. */
function closeResults(roomId: string, room: RoomState) {
    if (rooms.get(roomId) !== room || room.phase !== 'results') return;
    clearRoundTimers(room);
    room.phase = 'lobby';
    room.prompt = null;
    room.result = null;
    room.roundEndsAt = null;
    room.votes.clear();
    room.drawingSnapshots = { left: null, right: null };
    room.aiScores = { left: null, right: null };
    emitVoteStatus(roomId, room);
    room.historyLeft = [];
    room.historyRight = [];
    room.indexLeft = -1;
    room.indexRight = -1;
    // Artists who left during results release their seats only when the
    // reveal finishes, so the roster changes together with the lobby UI.
    const changedMembers = new Set<string>(reconcileLobbyRoles(room));
    for (const changed of rotateArtists(room)) changedMembers.add(changed);
    emitRoleAssignments(roomId, room, changedMembers);
    io.to(roomId).emit('round_reset', { phase: room.phase, roundNumber: room.roundNumber, scores: scoreSnapshot(room) });
    emitRoomState(roomId, room);
    emitRoundStatus(roomId, room);
    emitLobbySnapshot(roomId, room);
}

type StartError = 'not_in_lobby' | 'need_artists' | 'need_judge';

function startRound(roomId: string, room: RoomState): { ok: true } | { ok: false; code: StartError } {
    if (room.phase !== 'lobby') return { ok: false, code: 'not_in_lobby' };
    if (connectedRoleCount(room, 'left') !== 1 || connectedRoleCount(room, 'right') !== 1) {
        return { ok: false, code: 'need_artists' };
    }
    if (eligibleVoters(room) < 1 && !aiJudgeAvailable) return { ok: false, code: 'need_judge' };

    clearRoundTimers(room);
    room.phase = 'drawing';
    room.roundNumber += 1;
    room.prompt = nextPrompt(room);
    room.result = null;
    room.hasStarted = true;
    room.ratedRound = ratedRoundFor(room);
    room.recorder = captureEnabled() ? new RoundRecorder(Date.now() + COUNTDOWN_MS) : null;
    room.votes.clear();
    room.drawingSnapshots = { left: null, right: null };
    room.aiScores = { left: null, right: null };
    room.scoringActive = false;
    emitVoteStatus(roomId, room);
    room.historyLeft = [];
    room.historyRight = [];
    room.indexLeft = -1;
    room.indexRight = -1;
    room.roundStartsAt = Date.now() + COUNTDOWN_MS;
    room.roundEndsAt = room.roundStartsAt + ROUND_DURATION_MS;
    io.to(roomId).emit('round_started', { startsAt: room.roundStartsAt, endsAt: room.roundEndsAt, durationMs: ROUND_DURATION_MS, prompt: room.prompt, roundNumber: room.roundNumber, scores: scoreSnapshot(room) });
    emitRoomState(roomId, room);
    room.tickTimer = setInterval(() => {
        if (room.phase !== 'drawing' || room.roundEndsAt === null) return;
        io.to(roomId).emit('round_timer', { endsAt: room.roundEndsAt, remainingMs: Math.max(0, room.roundEndsAt - Date.now()) });
    }, 1_000);
    room.endTimer = setTimeout(() => endDrawing(roomId, room), COUNTDOWN_MS + ROUND_DURATION_MS);
    emitLobbySnapshot(roomId, room);
    return { ok: true };
}

function endDrawing(roomId: string, room: RoomState) {
    if (rooms.get(roomId) !== room || room.phase !== 'drawing') return;
    clearRoundTimers(room);
    room.drewForMs = Math.min(ROUND_DURATION_MS, Date.now() - room.roundStartsAt);
    // Anyone who joined while the artists drew is a judge and gets a vote. A judge
    // who has gone does not: nobody should watch an empty vote count down.
    if (aiJudgeAvailable && eligibleVoters(room) === 0) return beginScoring(roomId, room);
    room.phase = 'voting';
    room.roundEndsAt = Date.now() + VOTING_DURATION_MS;
    io.to(roomId).emit('round_status', { phase: room.phase, endsAt: room.roundEndsAt, prompt: room.prompt, result: null, roundNumber: room.roundNumber, scores: scoreSnapshot(room) });
    room.endTimer = setTimeout(() => beginScoring(roomId, room), VOTING_DURATION_MS);
}

/** Nobody should wait out a vote that is already decided. */
function settleVotes(roomId: string, room: RoomState) {
    if (VOTE_SETTLE_MS <= 0 || room.phase !== 'voting' || room.settling || room.roundEndsAt === null) return;
    const judges = connectedMembers(room).filter(([, member]) => member.role === 'judge');
    const abandoned = !judges.length && aiJudgeAvailable;
    if (!abandoned && (!judges.length || judges.some(([socketId]) => !room.votes.has(socketId)))) return;
    const endsAt = Date.now() + VOTE_SETTLE_MS;
    if (endsAt >= room.roundEndsAt) return;
    room.settling = true;
    room.roundEndsAt = endsAt;
    clearTimeout(room.endTimer);
    room.endTimer = setTimeout(() => beginScoring(roomId, room), VOTE_SETTLE_MS);
    io.to(roomId).emit('voting_closing', { endsAt });
}

/**
 * Someone walked out mid-drawing. If the other artist has drawn something, the
 * round still ends properly for them: they win it, unrated. Returns false when
 * there is nothing to show.
 */
function leaveWinner(roomId: string, room: RoomState, leaverId: string, leaverName: string): boolean {
    const winnerEntry = [...room.members.values()].find((member) => (member.role === 'left' || member.role === 'right') && member.playerId !== leaverId);
    const side = winnerEntry?.role as Vote | undefined;
    if (!winnerEntry || !side || (side === 'left' ? room.indexLeft : room.indexRight) < 0) return false;
    clearRoundTimers(room);
    room.ratedRound = null;
    room.recorder = null;
    room.scoringActive = false;
    room.phase = 'results';
    room.votes.clear();
    winnerEntry.score += 1;
    room.lastRoundArtists = [winnerEntry.playerId, leaverId];
    room.roundEndsAt = Date.now() + RESULT_DISPLAY_MS;
    const winner = { playerId: winnerEntry.playerId, displayName: winnerEntry.displayName }, leaver = { playerId: leaverId, displayName: leaverName };
    room.result = {
        winner: side, leftVotes: 0, rightVotes: 0, displayUntil: room.roundEndsAt, roundNumber: room.roundNumber,
        leftArtist: side === 'left' ? winner : leaver, rightArtist: side === 'right' ? winner : leaver,
        scores: scoreSnapshot(room), judged: true, rated: false, leftBy: leaverName,
    };
    emitVoteStatus(roomId, room);
    io.to(roomId).emit('round_ended', room.result);
    emitLobbySnapshot(roomId, room);
    room.endTimer = setTimeout(() => closeResults(roomId, room), RESULT_DISPLAY_MS);
    return true;
}

function cancelRound(roomId: string, room: RoomState, reason: 'artist_disconnected' | 'artist_left', leaverId: string, leaverName: string, emitSnapshot = true) {
    if (room.phase !== 'drawing' && room.phase !== 'voting' && room.phase !== 'scoring') return;
    if (room.phase === 'drawing' && leaveWinner(roomId, room, leaverId, leaverName)) return;
    // Live tallies show who is losing, so quitting after the drawings are done
    // counts as a loss. Leaving mid-drawing cancels the round without a rating.
    if (room.ratedRound && room.phase !== 'drawing') {
        settleRating(roomId, room, room.ratedRound.left.playerId === leaverId ? 'right' : 'left', true);
    }
    room.ratedRound = null;
    room.recorder = null;
    clearRoundTimers(room);
    room.phase = 'lobby';
    room.prompt = null;
    room.result = null;
    room.roundEndsAt = null;
    room.votes.clear();
    room.drawingSnapshots = { left: null, right: null };
    room.aiScores = { left: null, right: null };
    room.scoringActive = false;
    room.historyLeft = [];
    room.historyRight = [];
    room.indexLeft = -1;
    room.indexRight = -1;
    io.to(roomId).emit('round_cancelled', { reason, phase: room.phase, name: leaverName });
    io.to(roomId).emit('round_reset', { phase: room.phase, reason });
    emitRoomState(roomId, room);
    emitRoundStatus(roomId, room);
    emitVoteStatus(roomId, room);
    if (emitSnapshot) emitLobbySnapshot(roomId, room);
}

async function removeSocketFromRoom(socket: Socket, reason: 'artist_left' | 'artist_disconnected' = 'artist_left') {
    const roomId = socketRooms.get(socket.id);
    if (!roomId) return;

    socketRooms.delete(socket.id);
    await socket.leave(roomId);
    removeMember(roomId, socket.id, reason);
}

function removeMember(roomId: string, socketId: string, reason: 'artist_left' | 'artist_disconnected') {
    const room = rooms.get(roomId);
    if (!room) return;
    const member = room.members.get(socketId);
    if (!member) return;

    room.members.delete(socketId);
    room.rotationQueue = room.rotationQueue.filter((playerId) => playerId !== member.playerId);
    room.votes.delete(socketId);
    socketRooms.delete(socketId);
    if (room.hostId === socketId) room.hostId = null;
    io.to(roomId).emit('member_left', { name: member.displayName });
    if (member.role === 'left' || member.role === 'right') cancelRound(roomId, room, reason, member.playerId, member.displayName, false);
    transferHost(room);
    const changedMembers = reconcileLobbyRoles(room);
    emitRoleAssignments(roomId, room, changedMembers);
    if (room.members.size === 0) {
        clearRoundTimers(room);
        rooms.delete(roomId);
        return;
    }
    emitVoteStatus(roomId, room);
    emitLobbySnapshot(roomId, room);
}

function handleDisconnect(roomId: string, socketId: string, final = false) {
    const room = rooms.get(roomId);
    const member = room?.members.get(socketId);
    if (!room || !member) return;

    const artist = member.role === 'left' || member.role === 'right';
    if (artist && !final && ARTIST_HOLD_MS > 0 && (room.phase === 'drawing' || room.phase === 'voting' || room.phase === 'scoring')) {
        // The seat, the drawing and the clock all stay. A refresh is not a forfeit.
        const roundNumber = room.roundNumber;
        setTimeout(() => {
            // Reconnecting moves the member to a new socket, so this one is gone by then.
            if (rooms.get(roomId) === room && room.members.has(socketId) && room.roundNumber === roundNumber) handleDisconnect(roomId, socketId, true);
        }, ARTIST_HOLD_MS);
        transferHost(room);
        emitVoteStatus(roomId, room);
        emitLobbySnapshot(roomId, room);
        return;
    }
    const vacatedRole = member.role;
    const changedMembers = new Set<string>();
    if (artist) cancelRound(roomId, room, 'artist_disconnected', member.playerId, member.displayName, false);
    // In the lobby an offline artist seat may be filled immediately, but the
    // disconnected member stays in the room for the reconnect grace period.
    if (room.phase === 'lobby' && artist) {
        const replacement = queuedMembers(room, true).find(([, candidate]) => candidate.role === 'judge');
        if (replacement) {
            member.role = 'judge';
            replacement[1].role = vacatedRole;
            changedMembers.add(replacement[0]);
        }
        reconcileLobbyRoles(room, changedMembers);
    }
    transferHost(room);
    emitRoleAssignments(roomId, room, changedMembers);
    emitVoteStatus(roomId, room);
    emitLobbySnapshot(roomId, room);
    settleVotes(roomId, room);
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
}

function requestedDisplayName(socket: Socket, data?: unknown): string | null {
    const payload = asRecord(data);
    const auth = asRecord(socket.handshake.auth);
    return sanitizeDisplayName(payload?.displayName ?? payload?.name ?? auth?.displayName ?? auth?.name);
}

async function admit(socket: Socket, roomId: string, displayName: string | null) {
    const room = rooms.get(roomId) ?? createRoom(roomId)[1];
    const token = sanitizeSessionId(socket.handshake.auth?.sessionId);
    const previousId = token ? identities.get(token) : undefined;
    const previousRoomId = previousId ? socketRooms.get(previousId) : undefined;
    if (previousId && previousId !== socket.id && reservations.has(previousId) && previousRoomId && previousRoomId !== roomId) {
        clearTimeout(reservations.get(previousId));
        reservations.delete(previousId);
        removeMember(previousRoomId, previousId, 'artist_left');
    }
    if (previousId && previousId !== socket.id && reservations.has(previousId) && socketRooms.get(previousId) === roomId) {
        const previousMember = room.members.get(previousId);
        clearTimeout(reservations.get(previousId));
        reservations.delete(previousId);
        socketRooms.delete(previousId);
        room.members.delete(previousId);
        if (previousMember) {
            room.members.set(socket.id, {
                ...previousMember,
                displayName: displayName ?? previousMember.displayName,
            });
            if (room.hostId === previousId) room.hostId = socket.id;
        }
        const vote = room.votes.get(previousId);
        room.votes.delete(previousId);
        if (vote) room.votes.set(socket.id, vote);
        socketRooms.set(socket.id, roomId);
        try {
            await socket.join(roomId);
            transferHost(room);
        } catch (error) {
            const failedMember = room.members.get(socket.id);
            room.members.delete(socket.id);
            if (failedMember) room.rotationQueue = room.rotationQueue.filter((playerId) => playerId !== failedMember.playerId);
            room.votes.delete(socket.id);
            socketRooms.delete(socket.id);
            if (room.hostId === socket.id) room.hostId = null;
            transferHost(room);
            if (room.members.size === 0) {
                clearRoundTimers(room);
                rooms.delete(roomId);
            }
            throw error;
        }
    }
    if (previousId && previousId !== socket.id && io.sockets.sockets.get(previousId)?.connected) {
        return { ok: false as const, code: 'session_in_use' };
    }
    if (token) identities.set(token, socket.id);
    const existingMember = room.members.get(socket.id);
    if (existingMember) {
        if (displayName) existingMember.displayName = displayName;
        const changedMembers = reconcileLobbyRoles(room);
        emitRoleAssignments(roomId, room, changedMembers);
        transferHost(room);
        return { ok: true as const, roomId, role: existingMember.role, room };
    }
    if (room.members.size >= ROOM_CAPACITY) return { ok: false as const, code: 'room_full' };

    await removeSocketFromRoom(socket);
    const role = roleForRoom(room);
    room.members.set(socket.id, {
        playerId: randomUUID(),
        role,
        displayName: displayName ?? `Player ${room.nextMemberNumber++}`,
        score: 0,
        joinedAt: Date.now(),
        ratingKey: hashPlayerKey(asRecord(socket.handshake.auth)?.playerKey),
        rating: null,
    }); // Reserve before yielding to the adapter.
    room.rotationQueue.push(room.members.get(socket.id)!.playerId);
    room.lively = true;
    if (!room.hostId) room.hostId = socket.id;
    socketRooms.set(socket.id, roomId);
    try {
        await socket.join(roomId);
        const changedMembers = reconcileLobbyRoles(room);
        emitRoleAssignments(roomId, room, changedMembers);
        transferHost(room);
    } catch (error) {
        const failedMember = room.members.get(socket.id);
        room.members.delete(socket.id);
        if (failedMember) room.rotationQueue = room.rotationQueue.filter((playerId) => playerId !== failedMember.playerId);
        if (room.hostId === socket.id) room.hostId = null;
        socketRooms.delete(socket.id);
        if (room.members.size === 0) {
            clearRoundTimers(room);
            rooms.delete(roomId);
        }
        throw error;
    }
    const admitted = room.members.get(socket.id);
    if (admitted) loadRating(roomId, room, admitted);
    return { ok: true as const, roomId, role: admitted?.role ?? role, room };
}

function emitAssignment(socket: Socket, roomId: string, role: RoomRole, room: RoomState) {
    socket.emit('room_assigned', {
        roomId,
        role,
        capacity: ROOM_CAPACITY,
        memberCount: room.members.size,
        hostId: room.hostId,
        isHost: room.hostId === socket.id,
        displayName: room.members.get(socket.id)?.displayName,
        playerId: room.members.get(socket.id)?.playerId,
        score: room.members.get(socket.id)?.score,
        roundNumber: room.roundNumber,
        scores: scoreSnapshot(room),
        source: room.source,
        visibility: room.visibility,
    });
    if (role === 'judge') socket.emit('judge_assigned');
    else socket.emit('player_side_assigned', role);
    socket.emit('room_state', {
        left: { history: room.historyLeft, index: room.indexLeft },
        right: { history: room.historyRight, index: room.indexRight },
    });
    socket.emit('round_status', {
        phase: room.phase,
        startsAt: room.roundStartsAt,
        endsAt: room.roundEndsAt,
        hasStarted: room.hasStarted,
        prompt: room.prompt,
        result: room.result,
        vote: room.votes.get(socket.id) ?? null,
        roundNumber: room.roundNumber,
        scores: scoreSnapshot(room),
    });
    socket.emit('vote_status', voteStatus(room));
    socket.emit('vote_tally', voteTally(room));
    socket.emit('room_snapshot', roomSnapshot(roomId, room));
    socket.emit('lobby_state', roomSnapshot(roomId, room));
}

io.on('connection', (socket) => {
    console.log(`User connected: ${socket.id}`)

    socket.on('join_room', async (data: unknown) => {
        if (!allowSocketEvent(socket, 'join_room')) return;
        const payload = asRecord(data);
        const cleanRoomId = sanitizeRoomId(typeof data === 'string' ? data : payload?.roomId ?? payload?.room);
        if (!cleanRoomId) {
            logSecurityEvent({
                event: 'invalid_input',
                source: socket.id,
                details: { socketEvent: 'join_room', reason: 'invalid_room_id' },
            });
            socket.emit('room_join_error', { code: 'invalid_room' });
            return;
        }
        await withAdmissionLock(async () => {
            // Only a host may open a room. A mistyped code must not quietly make a new one.
            if (payload?.mustExist === true && !rooms.has(cleanRoomId)) {
                socket.emit('room_join_error', { code: 'room_not_found', roomId: cleanRoomId });
                return;
            }
            const result = await admit(socket, cleanRoomId, requestedDisplayName(socket, data));
            if (!result.ok) {
                socket.emit('room_join_error', { code: result.code, roomId: cleanRoomId });
                return;
            }
            emitAssignment(socket, result.roomId, result.role, result.room);
            emitLobbySnapshot(result.roomId, result.room);
        });
    });

    socket.on('find_match', async (data?: unknown) => {
        if (!allowSocketEvent(socket, 'find_match')) return;
        const { rating } = await getRating(hashPlayerKey(asRecord(socket.handshake.auth)?.playerKey))
            .catch(() => ({ rating: START_RATING }));
        if (!socket.connected) return;
        await withAdmissionLock(async () => {
            const open = [...rooms.entries()]
                .filter(([, room]) => room.visibility === 'public' && room.members.size < ROOM_CAPACITY)
                .map(([id, room]) => ({ id, size: room.members.size, rating: roomRating(room) }));
            const roomId = pickRoom(open, rating) ?? createRoom(undefined, 'matchmaking')[0];
            const result = await admit(socket, roomId, requestedDisplayName(socket, data));
            if (result.ok) {
                emitAssignment(socket, result.roomId, result.role, result.room);
                emitLobbySnapshot(result.roomId, result.room);
            }
        });
    });

    socket.on('start_round', async (data: { room: string }) => {
        if (!allowSocketEvent(socket, 'start_round')) return;
        const cleanRoomId = sanitizeRoomId(data?.room);
        if (!cleanRoomId) return;
        await withAdmissionLock(() => {
            const room = rooms.get(cleanRoomId);
            const member = room?.members.get(socket.id);
            // A result belongs to both artists, so neither can end it for the other.
            if (room && member && room.phase === 'results') {
                const artists = connectedMembers(room).filter(([, candidate]) => candidate.role !== 'judge').map(([, candidate]) => candidate.playerId);
                if (member.role === 'judge') return;
                room.onward.add(member.playerId);
                if (!artists.every((playerId) => room.onward.has(playerId))) { emitLobbySnapshot(cleanRoomId, room); return; }
                closeResults(cleanRoomId, room);
                startRound(cleanRoomId, room);
                return;
            }
            if (!room || !member || room.hostId !== socket.id) {
                socket.emit('round_start_error', { code: 'not_host' });
                return;
            }
            const result = startRound(cleanRoomId, room);
            if (!result.ok) socket.emit('round_start_error', result);
        });
    });

    socket.on('set_display_name', (data: unknown) => {
        if (!allowSocketEvent(socket, 'set_display_name')) return;
        const payload = asRecord(data);
        const roomId = sanitizeRoomId(payload?.room ?? payload?.roomId ?? socketRooms.get(socket.id));
        const name = sanitizeDisplayName(payload?.displayName ?? payload?.name);
        const room = roomId ? rooms.get(roomId) : undefined;
        const member = room?.members.get(socket.id);
        if (!roomId || !room || !member || !name) {
            socket.emit('display_name_error', { code: 'invalid_name_or_room' });
            return;
        }
        member.displayName = name;
        emitLobbySnapshot(roomId, room);
    });

    socket.on('cast_vote', (data: { room: string; vote: Vote }) => {
        if (!allowSocketEvent(socket, 'cast_vote')) return;
        const cleanRoomId = sanitizeRoomId(data?.room);
        if (!cleanRoomId) return;
        const room = rooms.get(cleanRoomId);
        if (!room || room.phase !== 'voting' || room.roundEndsAt === null || Date.now() >= room.roundEndsAt) return;
        if (room.members.get(socket.id)?.role !== 'judge' || !connected(socket.id)) return;
        if (data.vote !== 'left' && data.vote !== 'right') return;

        room.votes.set(socket.id, data.vote); // One current vote per judge; subsequent votes replace it.
        room.recorder?.vote(room.members.get(socket.id)!.playerId, data.vote);
        emitVoteStatus(cleanRoomId, room);
        settleVotes(cleanRoomId, room);
    });

    socket.on('warming_up', (data: { on: boolean }) => {
        if (!allowSocketEvent(socket, 'artist_done')) return;
        const roomId = socketRooms.get(socket.id);
        const room = roomId ? rooms.get(roomId) : undefined;
        const member = room?.members.get(socket.id);
        if (!roomId || !room || !member) return;
        member.warmingUp = data?.on === true;
        emitLobbySnapshot(roomId, room);
    });

    // "I'm done": when both artists have said so, nobody waits for the clock.
    socket.on('artist_done', (data: { room: string; done: boolean }) => {
        if (!allowSocketEvent(socket, 'artist_done')) return;
        const roomId = sanitizeRoomId(data?.room);
        const room = roomId ? rooms.get(roomId) : undefined;
        const member = room?.members.get(socket.id);
        if (!roomId || !room || !member || member.role === 'judge' || room.phase !== 'drawing' || Date.now() < room.roundStartsAt) return;
        if (data.done === true) room.done.add(member.playerId); else room.done.delete(member.playerId);
        const artists = [...room.members.values()].filter((candidate) => candidate.role !== 'judge');
        const everyone = artists.length === 2 && artists.every((artist) => room.done.has(artist.playerId));
        emitLobbySnapshot(roomId, room);
        if (everyone) endDrawing(roomId, room);
    });

    // Judges can heckle while they wait. The words are fixed, so nothing needs moderating.
    socket.on('react', (data: { room: string; side: Vote; word: number }) => {
        if (!allowSocketEvent(socket, 'react')) return;
        const roomId = sanitizeRoomId(data?.room);
        const room = roomId ? rooms.get(roomId) : undefined;
        if (!roomId || !room || room.members.get(socket.id)?.role !== 'judge' || (room.phase !== 'drawing' && room.phase !== 'voting')) return;
        if ((data.side !== 'left' && data.side !== 'right') || !Number.isInteger(data.word) || data.word < 0 || data.word > 3) return;
        io.to(roomId).emit('reaction', { side: data.side, word: data.word });
    });

    socket.on('draw', (data: { room: string; drawStroke: Stroke; side: 'left' | 'right' }) => {
        if (!allowSocketEvent(socket, 'draw')) return;
        const cleanRoomId = sanitizeRoomId(data?.room);
        if (!cleanRoomId) return;
        if (data?.side !== 'left' && data?.side !== 'right') return;
        const stroke = sanitizeStroke(data?.drawStroke);
        if (!stroke) {
            logSecurityEvent({
                event: 'invalid_input',
                source: socket.id,
                details: { socketEvent: 'draw', reason: 'invalid_stroke' },
            });
            return;
        }

        const roomState = rooms.get(cleanRoomId);
        if (!roomState) return;
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt || Date.now() < roomState.roundStartsAt) return;
        const role = roomState.members.get(socket.id)?.role;
        if (role !== data.side) return;

        if (roomState.historyLeft.length + roomState.historyRight.length >= 2000) return;
        if (data.side === 'left') {
            roomState.historyLeft = roomState.historyLeft.slice(0, roomState.indexLeft + 1);
            roomState.historyLeft.push(stroke);
            roomState.indexLeft = roomState.historyLeft.length - 1;
        } else {
            roomState.historyRight = roomState.historyRight.slice(0, roomState.indexRight + 1);
            roomState.historyRight.push(stroke);
            roomState.indexRight = roomState.historyRight.length - 1;
        }
        roomState.recorder?.draw(data.side, stroke);

        socket.to(cleanRoomId).emit('opponent_draw', {
            side: data.side,
            stroke,
        });

        io.to(cleanRoomId).emit('room_state', {
            left: { history: roomState.historyLeft, index: roomState.indexLeft },
            right: { history: roomState.historyRight, index: roomState.indexRight },
        });
    });

    socket.on('submit_drawing', (data: { room: string; side: Vote; imageBase64: string }) => {
        if (!allowSocketEvent(socket, 'submit_drawing')) return;
        const roomId = sanitizeRoomId(data?.room);
        if (!roomId || (data?.side !== 'left' && data?.side !== 'right')) return;
        const room = rooms.get(roomId);
        if (!room || room.phase !== 'scoring' || !room.scoringActive) return;
        if (room.members.get(socket.id)?.role !== data.side) return;
        if (room.drawingSnapshots[data.side] !== null) return;

        const imageBase64 = typeof data.imageBase64 === 'string' ? data.imageBase64 : '';
        const validation = validateImage(imageBase64);
        if (!validation.ok) {
            logSecurityEvent({
                event: 'invalid_input',
                source: socket.id,
                details: { socketEvent: 'submit_drawing', reason: validation.reason, side: data.side },
            });
            return;
        }
        room.drawingSnapshots[data.side] = imageBase64;
        if (room.drawingSnapshots.left !== null && room.drawingSnapshots.right !== null) void judgeRound(roomId, room);
        else room.judgeTimer = setTimeout(() => void judgeRound(roomId, room), JUDGE_WAIT_MS);
    });

    const relayPreview = (eventName: 'draw_preview' | 'draw_partial', data: unknown) => {
        if (!allowSocketEvent(socket, eventName)) return;
        const payload = asRecord(data);
        const roomId = sanitizeRoomId(payload?.room ?? payload?.roomId);
        const side = payload?.side;
        const stroke = sanitizePreviewStroke(payload?.segment ?? payload?.stroke ?? payload?.drawStroke ?? payload?.preview);
        const previewId = payload?.strokeId ?? payload?.previewId;
        const strokeId = previewId == null ? null : sanitizePreviewId(previewId);
        if (!roomId || (side !== 'left' && side !== 'right') || !stroke || (strokeId === null && previewId != null)) return;
        const room = rooms.get(roomId);
        if (!room || room.phase !== 'drawing' || room.roundEndsAt === null || Date.now() >= room.roundEndsAt) return;
        if (room.members.get(socket.id)?.role !== side) return;
        socket.to(roomId).emit('opponent_draw_preview', { side, stroke, strokeId });
    };

    // draw_partial is accepted as an early-client alias; preview is canonical.
    socket.on('draw_preview', (data: unknown) => relayPreview('draw_preview', data));
    socket.on('draw_partial', (data: unknown) => relayPreview('draw_partial', data));

    const relayPreviewTerminal = (kind: 'end' | 'cancel', data: unknown) => {
        if (!allowSocketEvent(socket, `draw_preview_${kind}`)) return;
        const payload = asRecord(data);
        const roomId = sanitizeRoomId(payload?.room ?? payload?.roomId);
        const side = payload?.side;
        const previewId = payload?.strokeId ?? payload?.previewId;
        const strokeId = previewId == null ? null : sanitizePreviewId(previewId);
        if (!roomId || (side !== 'left' && side !== 'right') || (strokeId === null && previewId != null)) return;
        const room = rooms.get(roomId);
        if (!room || room.phase !== 'drawing' || room.roundEndsAt === null || Date.now() >= room.roundEndsAt) return;
        if (room.members.get(socket.id)?.role !== side) return;
        socket.to(roomId).emit(`opponent_draw_preview_${kind}`, { side, strokeId });
    };

    socket.on('draw_preview_end', (data: unknown) => relayPreviewTerminal('end', data));
    socket.on('draw_preview_cancel', (data: unknown) => relayPreviewTerminal('cancel', data));
    socket.on('draw_partial_end', (data: unknown) => relayPreviewTerminal('end', data));
    socket.on('draw_partial_cancel', (data: unknown) => relayPreviewTerminal('cancel', data));

    socket.on('redo', (data: { room: string }) => {
        if (!allowSocketEvent(socket, 'redo')) return;
        const cleanRoomId = sanitizeRoomId(data?.room);
        if (!cleanRoomId) return;
        const roomState = rooms.get(cleanRoomId);
        if (!roomState) return;
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt || Date.now() < roomState.roundStartsAt) return;

        const side = roomState.members.get(socket.id)?.role;
        if (side !== 'left' && side !== 'right') return;

        if (side === 'left') {
            if (roomState.indexLeft + 1 < roomState.historyLeft.length) {
                roomState.indexLeft += 1;
                roomState.recorder?.redo(side);
            }
        } else {
            if (roomState.indexRight + 1 < roomState.historyRight.length) {
                roomState.indexRight += 1;
                roomState.recorder?.redo(side);
            }
        }

        socket.to(cleanRoomId).emit('redo', { room: cleanRoomId });

        io.to(cleanRoomId).emit('room_state', {
            left: { history: roomState.historyLeft, index: roomState.indexLeft },
            right: { history: roomState.historyRight, index: roomState.indexRight },
        });
    });

    socket.on('undo', (data: { room: string }) => {
        if (!allowSocketEvent(socket, 'undo')) return;
        const cleanRoomId = sanitizeRoomId(data?.room);
        if (!cleanRoomId) return;
        const roomState = rooms.get(cleanRoomId);
        if (!roomState) return;
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt || Date.now() < roomState.roundStartsAt) return;

        const side = roomState.members.get(socket.id)?.role;
        if (side !== 'left' && side !== 'right') return;

        if (side === 'left') {
            if (roomState.indexLeft >= 0) {
                roomState.indexLeft -= 1;
                roomState.recorder?.undo(side);
            }
        } else {
            if (roomState.indexRight >= 0) {
                roomState.indexRight -= 1;
                roomState.recorder?.undo(side);
            }
        }

        socket.to(cleanRoomId).emit('undo', { room: cleanRoomId });

        io.to(cleanRoomId).emit('room_state', {
            left: { history: roomState.historyLeft, index: roomState.indexLeft },
            right: { history: roomState.historyRight, index: roomState.indexRight },
        });
    });

    socket.on('leave_room', (ack?: () => void) => {
        if (!allowSocketEvent(socket, 'leave_room')) return;
        void withAdmissionLock(async () => {
            const token = sanitizeSessionId(socket.handshake.auth?.sessionId);
            if (reservations.has(socket.id)) {
                clearTimeout(reservations.get(socket.id));
                reservations.delete(socket.id);
            }
            await removeSocketFromRoom(socket, 'artist_left');
            if (token && identities.get(token) === socket.id) identities.delete(token);
            if (typeof ack === 'function') ack();
        });
    });

    socket.on('disconnect', () => {
        console.log(`User ${socket.id} disconnected.`);
        socketLimiter.clear(socket.id);
        const roomId = socketRooms.get(socket.id);
        if (roomId) handleDisconnect(roomId, socket.id);
        reservations.set(socket.id, setTimeout(() => {
            void withAdmissionLock(async () => {
                reservations.delete(socket.id);
                await removeSocketFromRoom(socket);
                const token = sanitizeSessionId(socket.handshake.auth?.sessionId);
                if (token && identities.get(token) === socket.id) identities.delete(token);
            });
        }, RECONNECT_MS));
    });
});


const router = express.Router();
/** A session counts as active for this long after its last heartbeat. */
const INACTIVE_MS = 2 * 60_000;
/** Coming back within this gap continues the same visit. */
const VISIT_GAP_MS = 30 * 60_000;

async function getStats() {
    const { rows } = await db.execute({
        sql: `SELECT visits, total_playtime_seconds,
                (SELECT COUNT(*) FROM sessions WHERE last_seen_at >= ?) AS active
              FROM stats WHERE id = 1`,
        args: [Date.now() - INACTIVE_MS],
    });
    return {
        visits: Number(rows[0]?.visits ?? 0),
        totalPlaytimeSeconds: Number(rows[0]?.total_playtime_seconds ?? 0),
        activeUsers: Number(rows[0]?.active ?? 0),
    };
}

/**
 * Credit the time since the previous heartbeat. A longer gap means the tab was
 * closed or asleep, so it adds nothing.
 */
function creditPlaytime(sessionId: string, now: number) {
    return {
        sql: `UPDATE stats SET total_playtime_seconds = total_playtime_seconds + COALESCE(
                (SELECT MAX(0, ? - last_seen_at) / 1000 FROM sessions WHERE session_id = ? AND last_seen_at >= ?), 0)
              WHERE id = 1`,
        args: [now, sessionId, now - INACTIVE_MS],
    };
}

// Each update is one atomic batch, so overlapping requests cannot count twice.
async function touchSession(sessionId: string) {
    const now = Date.now();
    await db.batch([
        { sql: `DELETE FROM sessions WHERE last_seen_at < ?`, args: [now - VISIT_GAP_MS] },
        creditPlaytime(sessionId, now),
        {
            sql: `UPDATE stats SET visits = visits + 1
                  WHERE id = 1 AND NOT EXISTS (SELECT 1 FROM sessions WHERE session_id = ?)`,
            args: [sessionId],
        },
        {
            sql: `INSERT INTO sessions (session_id, started_at, last_seen_at) VALUES (?, ?, ?)
                  ON CONFLICT(session_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
            args: [sessionId, now, now],
        },
    ], 'write');
}

/** Mark a session inactive but keep it, so a refresh is not a second visit. */
async function endSession(sessionId: string) {
    const now = Date.now();
    await db.batch([
        creditPlaytime(sessionId, now),
        {
            sql: `UPDATE sessions SET last_seen_at = ? WHERE session_id = ? AND last_seen_at >= ?`,
            args: [now - INACTIVE_MS - 1, sessionId, now - INACTIVE_MS],
        },
    ], 'write');
}

function statsRoute(update: (sessionId: string) => Promise<void>): express.RequestHandler {
    return async (req, res) => {
        const sessionId = sanitizeSessionId(req.body?.sessionId ?? req.query?.sessionId);
        if (!sessionId) {
            logSecurityEvent({
                event: 'invalid_input',
                source: req.ip,
                details: { path: req.path, reason: 'invalid_session_id' },
            });
            res.status(400).json({ ok: false, error: 'missing or invalid sessionId' });
            return;
        }
        await update(sessionId);
        res.json(await getStats());
    };
}

router.post('/api/stats/visit', statsRoute(touchSession));
router.post('/api/stats/heartbeat', statsRoute(touchSession));
router.post('/api/stats/session/end', statsRoute(endSession));

router.get('/api/stats', async (_req, res) => {
    res.json(await getStats());
});

/** Lets an invite say who sent it, before the guest has joined. */
router.get('/api/rooms/:id', (req, res) => {
    const roomId = sanitizeRoomId(req.params.id);
    const room = roomId ? rooms.get(roomId) : undefined;
    if (!room) return res.status(404).json({ ok: false, error: 'not found' });
    return res.json({ host: (room.hostId ? room.members.get(room.hostId)?.displayName : null) ?? null, people: room.members.size });
});

router.get('/api/leaderboard', async (_req, res) => {
    res.json({ players: await getLeaderboard() });
});

router.post('/api/visit', async (req, res) => {
    const visitor = hashPlayerKey(req.body?.playerKey);
    if (!visitor) return res.status(400).json({ ok: false, error: 'missing or invalid playerKey' });
    await recordVisit(visitor, req.body);
    return res.status(204).end();
});

router.get('/api/channels', async (req, res) => {
    if (!adminEnabled()) return res.status(503).json({ ok: false, error: 'ADMIN_KEY is not set' });
    if (!isAdmin(req.headers.authorization)) return res.status(401).json({ ok: false, error: 'unauthorized' });
    const days = Number(req.query.days);
    res.set('Cache-Control', 'no-store');
    return res.json(await getChannels(Number.isFinite(days) ? days : 0));
});

// Finished rounds for the local reel studio. Disabled unless REELS_TOKEN is set.
router.get('/api/reels/rounds', async (req, res, next) => {
    const auth = reelsTokenMatches(req.get('authorization'));
    if (auth === null) return next();
    if (!auth) {
        logSecurityEvent({ event: 'reels_unauthorized', severity: 'warn', source: req.ip, details: {} });
        return res.status(401).json({ ok: false, error: 'unauthorized' });
    }
    const after = Number(req.query.after ?? 0);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const rounds = await listCaptures(Number.isFinite(after) ? after : 0, limit);
    res.json({ ok: true, rounds });
});

app.use(router);

// In the production build this process also serves Vite's output, keeping the
// app, API, and Socket.IO on one origin. The compiled entry lives at
// server/dist/server/index.js, three levels below the repository's dist/.
const moduleDir = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(moduleDir, '../../../dist');
const clientIndexHtml = join(clientDir, 'index.html');
const staticFrontendEnabled = existsSync(clientIndexHtml);
if (staticFrontendEnabled) {
    // Link previews need an absolute image URL, so invite links shared in chat
    // apps show the card. CORS_ORIGIN already names the public origin.
    const indexHtml = readFileSync(clientIndexHtml, 'utf8')
        .replace('content="/og.png"', () => `content="${ALLOWED_ORIGINS[0] ?? ''}/og.png"`);
    app.use(express.static(clientDir, { index: false }));
    app.use((req, res, next) => {
        if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
        res.type('html').send(indexHtml);
    });
}

// Unknown routes: log and return a generic 404 (no route enumeration hints).
app.use((req, res) => {
    logSecurityEvent({
        event: 'not_found',
        severity: 'info',
        source: req.ip,
        details: { method: req.method, path: req.originalUrl },
    });
    res.status(404).json({ ok: false, error: 'not found' });
});

// Central error handler: log the real error server-side, return a generic
// message to the client so stack traces / internals are never leaked.
app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    void _next;
    logSecurityEvent({
        event: 'unhandled_error',
        severity: 'alert',
        source: req.ip,
        details: { path: req.originalUrl, message: err instanceof Error ? err.message : String(err) },
    });
    res.status(500).json({ ok: false, error: 'internal server error' });
});

(async () => {
    try {
        await initDb();
        await initReelsDb();
        await initDuelsDb();
        server.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
            console.log(staticFrontendEnabled
                ? `Serving static frontend from ${clientDir}`
                : `Static frontend disabled (no index.html at ${clientIndexHtml}); API and websockets only`);
        });
    } catch (err) {
        console.error("Failed to initialize DB:", err);
        process.exit(1);
    }
})();
