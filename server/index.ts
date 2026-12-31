import express from 'express';
import { createServer } from 'node:http';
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
import { logSecurityEvent } from './logger.js';
import { pickRoom, START_RATING, type Outcome } from './elo.js';
import { getLeaderboard, getRating, hashPlayerKey, recordMatch, type RatedArtist, type RatingChange } from './rating.js';
import { scoreDrawing, validateImage, type ScoreResult } from './scoring.js';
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
app.use(express.json({ limit: '16kb' }));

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
const RESULT_DISPLAY_MS = durationFromEnv('RESULT_DISPLAY_MS', process.env.NODE_ENV === 'test' ? 500 : 8_000);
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
const VOTING_DURATION_MS = durationFromEnv('VOTING_DURATION_MS', process.env.NODE_ENV === 'test' ? 1000 : 15_000);
const RECONNECT_MS = durationFromEnv('RECONNECT_MS', 60_000);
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
        aiError?: string | null;
        rated?: boolean;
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
}

const rooms = new Map<string, RoomState>();
const socketRooms = new Map<string, string>();

// Keep generated matchmaking codes short and easy to read aloud/type. Omit
// characters that are commonly confused (0/O and 1/I) from the alphabet.
const MATCH_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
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
        votes: new Map(),
        drawingSnapshots: { left: null, right: null },
        aiScores: { left: null, right: null },
        scoringActive: false,
        hasStarted: false,
        recorder: null,
        endTimer: undefined,
        tickTimer: undefined,
        scoringTimer: undefined,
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
    room.endTimer = undefined;
    room.tickTimer = undefined;
    room.scoringTimer = undefined;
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
        connected: connected(id),
        isHost: room.hostId === id,
    }));
    return {
        roomId,
        capacity: ROOM_CAPACITY,
        source: room.source,
        visibility: room.visibility,
        memberCount: participants.length,
        connectedCount: participants.filter((participant) => participant.connected).length,
        hostId: room.hostId,
        roundNumber: room.roundNumber,
        scores: scoreSnapshot(room),
        participants,
    };
}

function emitLobbySnapshot(roomId: string, room: RoomState) {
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

async function scoreSide(roomId: string, room: RoomState, side: Vote, imageBase64: string) {
    const result = await scoreDrawing({
        promptText: room.prompt ?? '',
        drawingBase64: imageBase64,
        playerId: `${roomId}:${side}`,
        roomId,
        side,
    });
    if (rooms.get(roomId) !== room || !room.scoringActive) return;
    room.aiScores[side] = result;
    if (room.aiScores.left && room.aiScores.right) finishRound(roomId, room);
}

function beginScoring(roomId: string, room: RoomState) {
    if (room.phase !== 'voting' || room.scoringActive) return;
    clearRoundTimers(room);
    room.phase = 'scoring';
    room.scoringActive = true;
    room.roundEndsAt = Date.now() + AI_SCORING_WINDOW_MS;
    emitRoundStatus(roomId, room);
    io.to(roomId).emit('request_drawings', { room: roomId, deadline: room.roundEndsAt });
    room.scoringTimer = setTimeout(() => finishRound(roomId, room), AI_SCORING_WINDOW_MS);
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
        votingStartsAt: ROUND_DURATION_MS,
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
    if (leftScore > rightScore) room.votes.set(AI_VOTER_KEY, 'left');
    else if (rightScore > leftScore) room.votes.set(AI_VOTER_KEY, 'right');

    let leftVotes = 0;
    let rightVotes = 0;
    for (const vote of room.votes.values()) {
        if (vote === 'left') leftVotes += 1;
        else rightVotes += 1;
    }
    const winner: Vote | 'tie' = leftVotes === rightVotes
        ? leftScore === rightScore ? 'tie' : leftScore > rightScore ? 'left' : 'right'
        : leftVotes > rightVotes ? 'left' : 'right';
    const leftArtist = [...room.members.values()].find((member) => member.role === 'left');
    const rightArtist = [...room.members.values()].find((member) => member.role === 'right');
    const winningArtist = winner === 'left' ? leftArtist : winner === 'right' ? rightArtist : undefined;
    if (winningArtist) winningArtist.score += 1;
    room.lastRoundArtists = [leftArtist?.playerId, rightArtist?.playerId].filter((playerId): playerId is string => Boolean(playerId));
    const displayUntil = Date.now() + RESULT_DISPLAY_MS;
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
        aiError: describeAiError(room),
        // With no votes and no AI verdict nobody judged the round.
        rated: room.ratedRound !== null && room.votes.size > 0,
    };
    room.roundEndsAt = displayUntil;
    io.to(roomId).emit('round_ended', room.result);
    captureRound(roomId, room);
    if (room.result.rated) settleRating(roomId, room, winner);
    room.ratedRound = null;
    // Keep standings canonical during the reveal without mutating roles.
    emitLobbySnapshot(roomId, room);

    room.endTimer = setTimeout(() => {
        if (rooms.get(roomId) !== room || room.phase !== 'results') return;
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
    }, RESULT_DISPLAY_MS);
}

type StartError = 'not_in_lobby' | 'need_artists' | 'need_judge';

function startRound(roomId: string, room: RoomState): { ok: true } | { ok: false; code: StartError } {
    if (room.phase !== 'lobby') return { ok: false, code: 'not_in_lobby' };
    if (connectedRoleCount(room, 'left') !== 1 || connectedRoleCount(room, 'right') !== 1) {
        return { ok: false, code: 'need_artists' };
    }
    if (eligibleVoters(room) < 1) return { ok: false, code: 'need_judge' };

    clearRoundTimers(room);
    room.phase = 'drawing';
    room.roundNumber += 1;
    room.prompt = nextPrompt(room);
    room.result = null;
    room.hasStarted = true;
    room.ratedRound = ratedRoundFor(room);
    room.recorder = captureEnabled() ? new RoundRecorder() : null;
    room.votes.clear();
    room.drawingSnapshots = { left: null, right: null };
    room.aiScores = { left: null, right: null };
    room.scoringActive = false;
    emitVoteStatus(roomId, room);
    room.historyLeft = [];
    room.historyRight = [];
    room.indexLeft = -1;
    room.indexRight = -1;
    room.roundEndsAt = Date.now() + ROUND_DURATION_MS;
    io.to(roomId).emit('round_started', { endsAt: room.roundEndsAt, durationMs: ROUND_DURATION_MS, prompt: room.prompt, roundNumber: room.roundNumber, scores: scoreSnapshot(room) });
    emitRoomState(roomId, room);
    room.tickTimer = setInterval(() => {
        if (room.phase !== 'drawing' || room.roundEndsAt === null) return;
        io.to(roomId).emit('round_timer', { endsAt: room.roundEndsAt, remainingMs: Math.max(0, room.roundEndsAt - Date.now()) });
    }, 1_000);
    room.endTimer = setTimeout(() => {
        clearRoundTimers(room);
        room.phase = 'voting';
        room.roundEndsAt = Date.now() + VOTING_DURATION_MS;
        io.to(roomId).emit('round_status', { phase: room.phase, endsAt: room.roundEndsAt, prompt: room.prompt, result: null, roundNumber: room.roundNumber, scores: scoreSnapshot(room) });
        room.endTimer = setTimeout(() => beginScoring(roomId, room), VOTING_DURATION_MS);
    }, ROUND_DURATION_MS);
    return { ok: true };
}

function cancelRound(roomId: string, room: RoomState, reason: 'artist_disconnected' | 'artist_left', leaverId: string, emitSnapshot = true) {
    if (room.phase !== 'drawing' && room.phase !== 'voting' && room.phase !== 'scoring') return;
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
    io.to(roomId).emit('round_cancelled', { reason, phase: room.phase });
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
    if (member.role === 'left' || member.role === 'right') cancelRound(roomId, room, reason, member.playerId, false);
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

function handleDisconnect(roomId: string, socketId: string) {
    const room = rooms.get(roomId);
    const member = room?.members.get(socketId);
    if (!room || !member) return;

    const artist = member.role === 'left' || member.role === 'right';
    const vacatedRole = member.role;
    const changedMembers = new Set<string>();
    if (artist) cancelRound(roomId, room, 'artist_disconnected', member.playerId, false);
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
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt) return;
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
        void scoreSide(roomId, room, data.side, imageBase64);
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
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt) return;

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
        if (roomState.phase !== 'drawing' || roomState.roundEndsAt === null || Date.now() >= roomState.roundEndsAt) return;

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
const INACTIVE_MS = 2 * 60_000;

async function getStats() {
    const statRes = await db.execute(
        `SELECT visits, total_playtime_seconds FROM stats WHERE id = ?`,
        [1]
    );
    const statRow = statRes.rows?.[0] ?? { visits: 0, total_playtime_seconds: 0 };

    const now = Date.now();
    const activeThreshold = now - INACTIVE_MS;
    const activeRes = await db.execute(
        `SELECT COUNT(*) AS count FROM sessions WHERE last_seen_at >= ?`,
        [activeThreshold]
    );
    const activeCount = Number(activeRes.rows?.[0]?.count ?? 0);

    return {
        visits: Number(statRow.visits ?? 0),
        totalPlaytimeSeconds: Number(statRow.total_playtime_seconds ?? 0),
        activeUsers: activeCount,
    };
}

async function pruneInactive() {
    const now = Date.now();
    const cutoff = now - INACTIVE_MS;

    const toPruneRes = await db.execute(
        `SELECT session_id, last_seen_at FROM sessions WHERE last_seen_at < ?`,
        [cutoff]
    );
    const rows = toPruneRes.rows ?? [];
    if (rows.length === 0) return;

    let totalAdd = 0;
    for (const r of rows) {
        const lastSeen = Number(r.last_seen_at ?? 0);
        const deltaSec = Math.max(0, Math.floor((now - lastSeen) / 1000));
        totalAdd += deltaSec;
    }

    const batch: { sql: string; args?: (string | number)[] }[] = [];

    if (totalAdd > 0) {
        batch.push({
            sql: `UPDATE stats SET total_playtime_seconds = total_playtime_seconds + ? WHERE id = ?`,
            args: [totalAdd, 1],
        });
    }

    batch.push({
        sql: `DELETE FROM sessions WHERE last_seen_at < ?`,
        args: [cutoff],
    });

    await db.batch(batch); // atomic, no manual rollback needed
}

router.post("/api/stats/visit", async (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId ?? req.query?.sessionId);
    if (!sessionId) {
        logSecurityEvent({
            event: 'invalid_input',
            source: req.ip,
            details: { path: '/api/stats/visit', reason: 'invalid_session_id' },
        });
        return res.status(400).json({ ok: false, error: "missing or invalid sessionId" });
    }

    await pruneInactive();

    const existingRes = await db.execute(
        `SELECT 1 FROM sessions WHERE session_id = ?`,
        [sessionId]
    );
    if (existingRes.rows && existingRes.rows.length > 0) {
        return res.json({ ...(await getStats()), ok: true, recorded: false });
    }

    const now = Date.now();
    try {
        await db.batch([
            {
                sql: `INSERT INTO sessions (session_id, started_at, last_seen_at) VALUES (?, ?, ?)`,
                args: [sessionId, now, now],
            },
            {
                sql: `UPDATE stats SET visits = visits + 1 WHERE id = ?`,
                args: [1],
            },
        ]);
    } catch {
        return res.status(500).json({ ok: false, error: "db error" });
    }

    return res.json({ ...(await getStats()), ok: true, recorded: true });
});

router.post("/api/stats/heartbeat", async (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId ?? req.query?.sessionId);
    if (!sessionId) {
        logSecurityEvent({
            event: 'invalid_input',
            source: req.ip,
            details: { path: '/api/stats/heartbeat', reason: 'invalid_session_id' },
        });
        return res.status(400).json(await getStats());
    }

    const now = Date.now();
    const rowRes = await db.execute(
        `SELECT started_at, last_seen_at FROM sessions WHERE session_id = ?`,
        [sessionId]
    );
    const row = rowRes.rows?.[0];

    if (!row) {
        await db.execute(
            `INSERT INTO sessions (session_id, started_at, last_seen_at) VALUES (?, ?, ?)`,
            [sessionId, now, now]
        );
        await pruneInactive();
        return res.json(await getStats());
    }

    const lastSeen = Number(row.last_seen_at ?? 0);
    const deltaSeconds = Math.max(0, Math.floor((now - lastSeen) / 1000));

    if (deltaSeconds > 0) {
        try {
            await db.batch([
                {
                    sql: `UPDATE sessions SET last_seen_at = ? WHERE session_id = ?`,
                    args: [now, sessionId],
                },
                {
                    sql: `UPDATE stats SET total_playtime_seconds = total_playtime_seconds + ? WHERE id = ?`,
                    args: [deltaSeconds, 1],
                },
            ]);
        } catch {
            return res.status(500).json({ ok: false, error: "db error" });
        }
    } else {
        await db.execute(
            `UPDATE sessions SET last_seen_at = ? WHERE session_id = ?`,
            [now, sessionId]
        );
    }

    await pruneInactive();
    return res.json(await getStats());
});

router.post("/api/stats/session/end", async (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId ?? req.query?.sessionId);
    if (!sessionId) {
        logSecurityEvent({
            event: 'invalid_input',
            source: req.ip,
            details: { path: '/api/stats/session/end', reason: 'invalid_session_id' },
        });
        return res.status(400).json(await getStats());
    }

    const now = Date.now();
    const rowRes = await db.execute(
        `SELECT last_seen_at FROM sessions WHERE session_id = ?`,
        [sessionId]
    );
    const row = rowRes.rows?.[0];

    if (!row) {
        await pruneInactive();
        return res.json(await getStats());
    }

    const lastSeen = Number(row.last_seen_at ?? 0);
    const deltaSeconds = Math.max(0, Math.floor((now - lastSeen) / 1000));

    try {
        const batch: { sql: string; args: (string | number)[] }[] = [];
        if (deltaSeconds > 0) {
            batch.push({
                sql: `UPDATE stats SET total_playtime_seconds = total_playtime_seconds + ? WHERE id = ?`,
                args: [deltaSeconds, 1],
            });
        }
        batch.push({
            sql: `DELETE FROM sessions WHERE session_id = ?`,
            args: [sessionId],
        });
        await db.batch(batch);
    } catch {
        return res.status(500).json({ ok: false, error: "db error" });
    }

    await pruneInactive();
    return res.json(await getStats());
});

router.get("/api/stats", async (req, res) => {
    await pruneInactive();
    return res.json(await getStats());
});

router.get('/api/leaderboard', async (_req, res) => {
    res.json({ players: await getLeaderboard() });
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
