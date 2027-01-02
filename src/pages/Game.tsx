import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import { Brand } from '../components/brand';
import { Countdown } from '../components/countdown';
import { Crown } from '../components/crown';
import { DrawingTools } from '../components/drawingTools';
import type { Brush } from '../types/canvas.types';
import { LeaveSheet } from '../components/leaveSheet';
import { AiVerdict } from '../components/aiVerdict';
import { GameBar } from '../components/gameBar';
import { SoundSwitch } from '../components/soundSwitch';
import { SplitPage } from '../components/splitPage';
import { decide, explain } from '../solo/verdict';
import { shareCard } from '../solo/card';
import { asTimed } from '../solo/paint';
import { nextWord } from '../solo/api';
import type { Marks } from '../solo/words';
import type { Stroke } from '../types/canvas.types';
import { canvasPoint, redrawCanvas } from '../utils/canvasUtils';
import { getPlayerKey } from '../utils/playerKey';
import { play, playMusic, playVote, scratch, stopScratch } from '../utils/sound';
import { useLeaveGuard } from '../utils/useLeaveGuard';
import { useReveal } from '../utils/useReveal';
import { formatRoomCode } from '../utils/roomCode';
import { JudgeStream } from './Judge';
import { SoloRound } from './Solo';

type Side = 'left' | 'right';
type Role = Side | 'judge';
type Phase = 'lobby' | 'drawing' | 'voting' | 'scoring' | 'results';
type ScoreEntry = { playerId: string; displayName: string; score: number };
type RatingChange = { playerId: string; displayName: string; before: number; rating: number; delta: number };
type ResultArtist = { playerId: string; displayName: string };
type Result = { winner: Side | 'tie'; leftVotes: number; rightVotes: number; displayUntil?: number; roundNumber?: number; leftArtist?: ResultArtist | null; rightArtist?: ResultArtist | null; scores?: ScoreEntry[]; leftScore?: number; rightScore?: number; leftReasoning?: string | null; rightReasoning?: string | null; leftMarks?: Marks | null; rightMarks?: Marks | null; aiError?: string | null; rated?: boolean; judged?: boolean; leftBy?: string; blank?: boolean; ratings?: RatingChange[] };
type Status = { phase: Phase; startsAt?: number; endsAt: number | null; prompt: string | null; result: Result | null; vote?: Side | null; roundNumber?: number; scores?: ScoreEntry[] };
type History = { history: Stroke[]; index: number };
type Preview = { stroke: Stroke; strokeId: string | null };
type VoteStatus = { votesCast: number; eligibleVoters: number; connectedVotes?: number; leftVotes?: number; rightVotes?: number };
type Participant = { id: string; playerId?: string; displayName: string; role: Role; score?: number; rating?: number | null; connected: boolean; isHost: boolean; warmingUp?: boolean };
type LobbySnapshot = { roomId: string; capacity: number; aiJudge?: boolean; memberCount: number; connectedCount: number; hostId?: string; roundNumber?: number; scores?: ScoreEntry[]; participants: Participant[]; autoStartAt?: number | null; streak?: { playerId: string; count: number } | null; done?: string[]; onward?: string[] };
const empty = (): History => ({ history: [], index: -1 });
const NAME_KEY = 'drawoff-display-name';
const PREVIEW_MS = 45;
const REVEAL_MS = 5_000;
const REACTIONS = ['Ha!', 'Wow', 'Uh oh', 'What is it?'];

function exportCanvas(canvas: HTMLCanvasElement): string {
  const flattened = document.createElement('canvas');
  flattened.width = canvas.width;
  flattened.height = canvas.height;
  const context = flattened.getContext('2d');
  if (!context) return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  context.fillStyle = '#f7f7ff';
  context.fillRect(0, 0, flattened.width, flattened.height);
  context.drawImage(canvas, 0, 0);
  return flattened.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

function roomError(code?: string) {
  if (code === 'room_not_found') return 'No room has that code. Check it with your host: it is six letters and numbers.';
  if (code === 'room_full') return 'This room is full. Ask the host for a new invite or try another room.';
  if (code === 'session_in_use') return 'This seat is already open in another tab. Close that tab, then try again.';
  if (code === 'invalid_room') return 'That room code doesn’t look right. Check the invite and try again.';
  return 'We couldn’t join that room. It may have expired—try a new invite.';
}

export default function Game() {
  const { roomId: routeRoom } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Set by the Create page and kept through a refresh, so only a host can open a room.
  const hosting = (location.state as { create?: boolean } | null)?.create === true;
  // This one-shot marker distinguishes an explicit Home "Find a match" from a
  // browser refresh of /game, which must retain the reconnect room.
  const findMatchRequested = sessionStorage.getItem('drawoff-find-match') === '1';
  const initialRoom = routeRoom ?? (findMatchRequested ? '' : sessionStorage.getItem('drawoff-room') ?? '');
  const [room, setRoom] = useState(initialRoom);
  const roomRef = useRef(initialRoom);
  const [displayName, setDisplayName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [nameDraft, setNameDraft] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [role, setRole] = useState<Role | null>(null);
  const roleRef = useRef<Role | null>(null);
  const [playerId, setPlayerId] = useState('');
  const [playerScore, setPlayerScore] = useState(0);
  const [isHost, setIsHost] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<Status>({ phase: 'lobby', endsAt: null, prompt: null, result: null });
  const [roundNumber, setRoundNumber] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [vote, setVote] = useState<Side | null>(null);
  const [voteStatus, setVoteStatus] = useState<VoteStatus>({ votesCast: 0, eligibleVoters: 0 });
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [socketId, setSocketId] = useState('');
  const [capacity, setCapacity] = useState(5);
  const [aiJudge, setAiJudge] = useState(false);
  const [forfeit, setForfeit] = useState<RatingChange[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [brush, setBrush] = useState<Brush>({ tool: 'brush', colour: '#1b1840', width: 10 });
  const [joinFailed, setJoinFailed] = useState(false);
  const [autoStartAt, setAutoStartAt] = useState<number | null>(null);
  const [autoIn, setAutoIn] = useState(0);
  const [streak, setStreak] = useState<{ playerId: string; count: number } | null>(null);
  const [news, setNews] = useState('');
  const [done, setDone] = useState<string[]>([]);
  const [onward, setOnward] = useState<string[]>([]);
  const [hint, setHint] = useState('');
  const [host, setHost] = useState('');
  const [reactions, setReactions] = useState<Array<{ key: number; side: Side; word: number }>>([]);
  const reactionKey = useRef(0);
  // News about a round means nothing to someone who only just walked in.
  const sawRound = useRef(false);
  const [drawingOpen, setDrawingOpen] = useState(false);
  const [meanwhile, setMeanwhile] = useState<{ kind: 'solo'; slug: string; round: number } | { kind: 'judge' } | null>(null);
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const leavingTo = useRef('/');
  const upNext = nextWord();
  const socket = useRef<Socket | null>(null);
  const canvases = useRef<Record<Side, HTMLCanvasElement | null>>({ left: null, right: null });
  const histories = useRef<Record<Side, History>>({ left: empty(), right: empty() });
  const previews = useRef<Record<Side, Preview | null>>({ left: null, right: null });
  const active = useRef<{ side: Side; pointer: number; stroke: Stroke; strokeId: string; previewPointIndex: number } | null>(null);
  const lastPreviewAt = useRef(0);
  const lastMoveAt = useRef(0);
  const nameId = useId();
  const canDraw = connected && !done.includes(playerId) && drawingOpen && status.phase === 'drawing' && (role === 'left' || role === 'right');
  const left = participants.find(p => p.role === 'left');
  const right = participants.find(p => p.role === 'right');
  const hasJudge = participants.some(person => person.role === 'judge' && person.connected);
  const ready = Boolean(left?.connected && right?.connected && (hasJudge || aiJudge));

  function paint(side: Side) {
    const canvas = canvases.current[side];
    if (!canvas) return;
    const history = histories.current[side];
    const strokes = history.history.slice(0, history.index + 1);
    const temporary = active.current?.side === side ? active.current.stroke : previews.current[side]?.stroke;
    if (temporary) strokes.push(temporary);
    redrawCanvas(canvas, strokes, strokes.length - 1);
  }
  function paintAll() { paint('left'); paint('right'); }

  useEffect(() => {
    if (displayName.trim() || !routeRoom) return;
    fetch(`/api/rooms/${encodeURIComponent(routeRoom)}`).then(answer => answer.status === 404 ? Promise.reject(new Error('gone')) : answer.json()).then((data: { host?: string | null }) => setHost(data.host ?? ''))
      .catch((problem: Error) => { if (problem.message === 'gone') { setJoinFailed(true); setError(roomError('room_not_found')); } });
  }, [displayName, routeRoom]);

  useEffect(() => {
    if (!displayName.trim()) return;
    if (findMatchRequested) { sessionStorage.removeItem('drawoff-room'); sessionStorage.removeItem('drawoff-find-match'); }
    let sessionId = sessionStorage.getItem('drawoff-session');
    if (!sessionId) { sessionId = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join(''); sessionStorage.setItem('drawoff-session', sessionId); }
    const client = io({ auth: { sessionId, displayName, playerKey: getPlayerKey() } }); socket.current = client;
    const snapshot = (data: LobbySnapshot) => {
      setParticipants(data.participants ?? []); setCapacity(data.capacity ?? 5); setAiJudge(data.aiJudge === true); setAutoStartAt(data.autoStartAt ?? null); setStreak(data.streak ?? null); setDone(data.done ?? []); setOnward(data.onward ?? []);
      if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber);
      const mine = (data.participants ?? []).find(p => p.id === client.id) ?? (playerId ? (data.participants ?? []).find(p => p.playerId === playerId) : undefined);
      if (mine) { roleRef.current = mine.role; setRole(mine.role); setIsHost(mine.isHost); setPlayerId(mine.playerId ?? playerId); setPlayerScore(mine.score ?? 0); }
    };
    client.on('connect', () => {
      setError(''); setConnected(true); setSocketId(client.id ?? '');
      if (roomRef.current) client.emit('join_room', { roomId: roomRef.current, displayName, mustExist: !hosting });
      else client.emit('find_match', { displayName });
    });
    client.on('room_assigned', (data: { roomId: string; role: Role; capacity?: number; isHost?: boolean; playerId?: string; score?: number; roundNumber?: number }) => {
      roomRef.current = data.roomId; sessionStorage.setItem('drawoff-room', data.roomId); setRoom(data.roomId); roleRef.current = data.role; setRole(data.role); if (data.playerId) setPlayerId(data.playerId); if (typeof data.score === 'number') setPlayerScore(data.score); setCapacity(data.capacity ?? 5); setIsHost(Boolean(data.isHost)); if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setConnected(true);
    });
    client.on('room_snapshot', snapshot); client.on('lobby_state', snapshot);
    client.on('room_join_error', (data: { code?: string }) => {
      // A remembered public room can be gone after a break. Just find another.
      if (data.code === 'room_not_found' && !routeRoom) { roomRef.current = ''; sessionStorage.removeItem('drawoff-room'); setRoom(''); client.emit('find_match', { displayName }); return; }
      sessionStorage.removeItem('drawoff-room');
      setConnected(false); setJoinFailed(true); setError(roomError(data.code));
    });
    client.on('round_cancelled', (data: { name?: string; reason?: string }) => { if (data.name && sawRound.current) setNews(`${data.name} ${data.reason === 'artist_left' ? 'left' : 'lost connection'}, so that round doesn’t count.`); });
    client.on('reaction', (data: { side: Side; word: number }) => {
      const key = ++reactionKey.current;
      play('undo'); setReactions(old => [...old.slice(-5), { key, ...data }]);
      window.setTimeout(() => setReactions(old => old.filter(item => item.key !== key)), 1_800);
    });
    client.on('member_left', (data: { name: string }) => { if (sawRound.current) setNews(`${data.name} left.`); });
    client.on('voting_closing', (data: { endsAt: number }) => setStatus(old => old.phase === 'voting' ? { ...old, endsAt: data.endsAt } : old));
    client.on('round_start_error', (data: { code?: string }) => {
      const messages: Record<string, string> = { not_host: 'Only the host can start this round.', need_artists: 'Waiting for both artists to be connected.', need_judge: 'Waiting for at least one judge to join.', not_in_lobby: 'This round is already underway.' };
      setError(messages[data.code ?? ''] ?? 'The round could not start. Try again in a moment.');
    });
    client.on('round_status', (data: Status) => { active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus(data); setVote(data.vote ?? null); paintAll(); });
    client.on('round_started', (data: { startsAt?: number; endsAt: number; prompt: string; roundNumber?: number; scores?: ScoreEntry[] }) => { sawRound.current = true; setForfeit(null); setNews(''); setMeanwhile(null); active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus(old => ({ ...old, phase: 'drawing', startsAt: data.startsAt, endsAt: data.endsAt, prompt: data.prompt, result: null, roundNumber: data.roundNumber ?? old.roundNumber, scores: data.scores ?? old.scores })); setVote(null); setVoteStatus(old => ({ ...old, votesCast: 0, connectedVotes: typeof old.connectedVotes === 'number' ? 0 : undefined, leftVotes: 0, rightVotes: 0 })); paintAll(); });
    client.on('round_ended', (data: Result & { displayUntil: number }) => { active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus(old => ({ ...old, phase: 'results', endsAt: data.displayUntil, result: data, roundNumber: data.roundNumber ?? old.roundNumber, scores: data.scores ?? old.scores })); paintAll(); });
    client.on('round_reset', (data: { roundNumber?: number; scores?: ScoreEntry[] } = {}) => { active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus({ phase: 'lobby', endsAt: null, prompt: null, result: null, roundNumber: data.roundNumber ?? roundNumber, scores: data.scores }); setVote(null); setVoteStatus(old => ({ ...old, votesCast: 0, connectedVotes: typeof old.connectedVotes === 'number' ? 0 : undefined, leftVotes: 0, rightVotes: 0 })); paintAll(); });
    client.on('rating_update', (data: { roundNumber: number; forfeit: boolean; ratings: RatingChange[] }) => {
      if (data.forfeit) setForfeit(data.ratings);
      else setStatus(old => old.result && old.result.roundNumber === data.roundNumber ? { ...old, result: { ...old.result, ratings: data.ratings } } : old);
    });
    client.on('vote_status', (data: VoteStatus) => setVoteStatus(old => ({ ...old, ...data })));
    client.on('vote_tally', (data: Pick<VoteStatus, 'leftVotes' | 'rightVotes'>) => setVoteStatus(old => ({ ...old, ...data })));
    client.on('request_drawings', () => {
      const side = roleRef.current === 'left' || roleRef.current === 'right' ? roleRef.current : null;
      const canvas = side ? canvases.current[side] : null;
      if (!side || !canvas || !roomRef.current) return;
      try {
        client.emit('submit_drawing', { room: roomRef.current, side, imageBase64: exportCanvas(canvas) });
      } catch (exportError) {
        console.warn('Failed to export canvas for AI scoring', exportError);
      }
    });
    // Keep live previews through snapshots: a completed stroke can arrive while
    // another artist is still drawing, and snapshots only contain committed work.
    client.on('room_state', (data: Record<Side, History>) => { histories.current = data; paintAll(); });
    client.on('opponent_draw_preview', (data: { side: Side; stroke: Stroke; strokeId?: string | null }) => {
      if (data.side !== 'left' && data.side !== 'right') return;
      const strokeId = data.strokeId ?? null;
      const previous = previews.current[data.side];
      if (strokeId && previous?.strokeId === strokeId && previous.stroke.type === data.stroke.type && previous.stroke.colour === data.stroke.colour && previous.stroke.width === data.stroke.width) {
        previews.current[data.side] = { strokeId, stroke: { ...previous.stroke, points: [...previous.stroke.points, ...data.stroke.points.slice(1)].slice(-5000) } };
      } else previews.current[data.side] = { strokeId, stroke: { ...data.stroke, points: [...data.stroke.points] } };
      paint(data.side);
    });
    const clearPreview = (data: { side?: Side; strokeId?: string | null }) => { if (data.side === 'left' || data.side === 'right') { const preview = previews.current[data.side]; if (!data.strokeId || preview?.strokeId === data.strokeId) previews.current[data.side] = null; paint(data.side); } };
    client.on('opponent_draw_preview_end', clearPreview); client.on('opponent_draw_preview_cancel', clearPreview);
    const offline = () => { active.current = null; setConnected(false); paintAll(); };
    client.on('disconnect', offline); client.on('connect_error', offline);
    return () => { client.disconnect(); if (socket.current === client) socket.current = null; };
  // Canvas painting uses mutable refs; recreating the socket on every paint would drop a live game.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayName]);

  useEffect(() => { const tick = () => { setSeconds(status.endsAt ? Math.max(0, Math.ceil((status.endsAt - Math.max(Date.now(), status.startsAt ?? 0)) / 1000)) : 0); setDrawingOpen(status.phase === 'drawing' && Date.now() >= (status.startsAt ?? 0)); setAutoIn(autoStartAt ? Math.max(0, Math.ceil((autoStartAt - Date.now()) / 1000)) : 0); }; tick(); const timer = window.setInterval(tick, 100); return () => clearInterval(timer); }, [status.endsAt, status.startsAt, status.phase, autoStartAt]);
  useEffect(() => {
    const resize = () => {
      for (const side of ['left', 'right'] as const) {
        const canvas = canvases.current[side]; if (!canvas) continue;
        const rect = canvas.getBoundingClientRect(); const ratio = window.devicePixelRatio || 1;
        const pixelWidth = Math.round(rect.width * ratio); const pixelHeight = Math.round(rect.height * ratio);
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
        paint(side);
      }
    };
    const observer = new ResizeObserver(resize);
    for (const canvas of Object.values(canvases.current)) if (canvas) observer.observe(canvas);
    window.addEventListener('resize', resize); resize();
    return () => { observer.disconnect(); window.removeEventListener('resize', resize); };
  }, [status.phase]);

  /* Sound follows the round, never the other way round. */
  const lastPhase = useRef<Phase>('lobby');
  useEffect(() => {
    const before = lastPhase.current; lastPhase.current = status.phase;
    if (before === status.phase) return;
    if (status.phase === 'drawing') return;
    if (before === 'drawing') play('pensDown');
    else if (status.phase === 'scoring') play('verdict');
  }, [status.phase]);
  // The winner is not given away while both drawings play back.
  const revealed = useReveal(status.result?.leftBy ? 1 : REVEAL_MS, status.phase === 'results' ? status.roundNumber ?? 0 : `before-${status.phase}`);
  const over = status.phase !== 'results' || revealed >= 1;
  useEffect(() => {
    if (status.phase !== 'results') return;
    if (over) {
      const winner = status.result?.judged === false ? 'tie' : status.result?.winner;
      const lost = (roleRef.current === 'left' || roleRef.current === 'right') && winner !== roleRef.current;
      play(winner === 'tie' ? 'tie' : lost ? 'lose' : 'win');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over, status.phase]);
  useEffect(() => {
    if (status.phase !== 'results') return;
    const at = Math.min(1, revealed / .48);
    for (const side of ['left', 'right'] as const) {
      const canvas = canvases.current[side], history = histories.current[side], count = history.index + 1;
      if (canvas) redrawCanvas(canvas, history.history.slice(0, count), Math.ceil(count * at) - 1);
    }
  }, [status.phase, revealed]);
  useEffect(() => { if (drawingOpen) play('start'); }, [drawingOpen]);
  useEffect(() => {
    if (meanwhile) return; // the round played while waiting has its own sound
    playMusic(status.phase === 'drawing' ? !drawingOpen ? null : seconds > 0 && seconds <= 15 ? 'hurry' : 'drawing' : status.phase === 'voting' ? 'voting' : status.phase === 'lobby' && !joinFailed ? 'waiting' : null);
    if (status.phase === 'drawing' && seconds > 0 && seconds <= 10) play(seconds <= 3 ? 'lastTick' : 'tick');
  }, [status.phase, seconds, drawingOpen, meanwhile, joinFailed]);
  useEffect(() => () => { playMusic(null); stopScratch(); }, []);
  const heardVotes = useRef(0);
  useEffect(() => {
    const now = voteStatus.votesCast;
    if (status.phase === 'voting' && now > heardVotes.current) playVote(null);
    heardVotes.current = now;
  }, [voteStatus.votesCast, status.phase]);
  const present = participants.filter(person => person.connected).length;
  useEffect(() => {
    if (!news) return;
    const timer = window.setTimeout(() => setNews(''), 9_000);
    return () => window.clearTimeout(timer);
  }, [news]);
  const heardPresent = useRef(0);
  useEffect(() => {
    if (heardPresent.current > 0 && present !== heardPresent.current) play(present > heardPresent.current ? 'join' : 'leave');
    heardPresent.current = present;
  }, [present]);

  const finish = (cancel = false) => {
    stopScratch(); setHint('');
    const drawing = active.current; active.current = null; if (!drawing) return;
    if (socket.current?.connected) {
      socket.current.emit(cancel ? 'draw_preview_cancel' : 'draw_preview_end', { room: roomRef.current, side: drawing.side, strokeId: drawing.strokeId });
      if (!cancel && canDraw && seconds > 0) socket.current.emit('draw', { room: roomRef.current, side: drawing.side, drawStroke: drawing.stroke });
    }
    paint(drawing.side);
  };
  const sendPreview = (timestamp: number, force = false) => {
    const drawing = active.current; const now = timestamp;
    if (!drawing || !socket.current?.connected || (!force && now - lastPreviewAt.current < PREVIEW_MS)) return;
    const start = Math.max(0, drawing.previewPointIndex - 1);
    const end = Math.min(drawing.stroke.points.length, start + 128);
    const segment = { ...drawing.stroke, points: drawing.stroke.points.slice(start, end) };
    if (!segment.points.length) return;
    drawing.previewPointIndex = end;
    lastPreviewAt.current = now; socket.current.emit('draw_preview', { room: roomRef.current, side: drawing.side, strokeId: drawing.strokeId, segment });
  };
  const saveName = (event: FormEvent) => { event.preventDefault(); const name = nameDraft.trim().replace(/\s+/g, ' '); if (name.length < 2 || name.length > 24) return setError('Choose a display name between 2 and 24 characters.'); localStorage.setItem(NAME_KEY, name); setDisplayName(name); setError(''); };
  const copyInvite = async () => { try { await navigator.clipboard.writeText(`${window.location.origin}/game/${room}`); setCopied(true); play('copy'); window.setTimeout(() => setCopied(false), 1800); } catch { setError('Could not copy automatically. Select the room code to share it.'); } };
  const leaveRoom = (destination: string) => {
    roomRef.current = '';
    sessionStorage.removeItem('drawoff-room');
    const client = socket.current;
    if (!client?.connected) { navigate(destination); return; }
    let navigated = false;
    const finishNavigation = () => { if (!navigated) { navigated = true; navigate(destination); } };
    client.emit('leave_room', finishNavigation);
    window.setTimeout(finishNavigation, 250);
  };
  const inRound = status.phase === 'drawing' || status.phase === 'voting' || status.phase === 'scoring';
  const playing = inRound && (role === 'left' || role === 'right');
  // A question about a round that has moved on is out of date.
  useEffect(() => { leaveDialog.current?.close(); }, [status.phase]);
  useEffect(() => { socket.current?.emit('warming_up', { on: meanwhile !== null }); }, [meanwhile]);
  useLeaveGuard(playing, () => { leavingTo.current = '/'; if (!leaveDialog.current?.open) leaveDialog.current?.showModal(); });
  const askToLeave = (event: MouseEvent, destination = '/') => {
    event.preventDefault(); leavingTo.current = destination;
    if (playing) leaveDialog.current?.showModal(); else leaveRoom(destination);
  };
  const nameFor = (side: Side) => (side === 'left' ? left : right)?.displayName ?? `${side === 'left' ? 'First' : 'Second'} artist`;
  const resultArtistFor = (side: Side) => status.result?.[side === 'left' ? 'leftArtist' : 'rightArtist'] ?? null;
  const resultNameFor = (side: Side) => resultArtistFor(side)?.displayName ?? nameFor(side);
  const resultScoreFor = (side: Side) => {
    const artist = resultArtistFor(side);
    const participantScore = participants.find(person => person.playerId === artist?.playerId)?.score;
    return status.result?.scores?.find(entry => entry.playerId === artist?.playerId)?.score ?? participantScore ?? 0;
  };
  const aiScoreFor = (side: Side) => status.result?.[side === 'left' ? 'leftScore' : 'rightScore'];
  const aiReasoningFor = (side: Side) => status.result?.[side === 'left' ? 'leftReasoning' : 'rightReasoning'];
  const resultText = !status.result ? '' : !over && !status.result.leftBy ? revealed < .5 ? 'Pens down. Let’s see them.' : revealed < .72 && (voteStatus.leftVotes ?? 0) + (voteStatus.rightVotes ?? 0) > 0 ? 'The judges say…' : revealed < .93 && status.result.leftReasoning ? 'The AI says…' : 'And the winner is…' : status.result.leftBy ? `${status.result.leftBy} left. ${status.result.winner === role ? 'You win!' : `${resultNameFor(status.result.winner as Side)} wins!`}` : status.result.judged === false ? 'No verdict' : status.result.winner === 'tie' ? 'A glorious tie!' : role === status.result.winner ? `You beat ${resultNameFor(role === 'left' ? 'right' : 'left')}!` : role === 'left' || role === 'right' ? `${resultNameFor(status.result.winner)} beat you.` : `${resultNameFor(status.result.winner)} wins!`;
  const myRating = participants.find(person => person.playerId === playerId)?.rating;
  const ratingFor = (side: Side) => status.result?.ratings?.find(change => change.playerId === resultArtistFor(side)?.playerId);
  const forfeitWinner = forfeit?.find(change => change.delta > 0);
  const startLabel = roundNumber > 0 ? 'Start next round' : 'Start the drawOff';

  const winner = status.phase === 'results' && over && status.result?.judged !== false && status.result?.winner !== 'tie' ? status.result?.winner : undefined;
  const judges = participants.filter(person => person.role === 'judge');
  const points = (score?: number) => typeof score === 'number' ? `${score} point${score === 1 ? '' : 's'}` : '';

  const undo = () => { play('undo'); socket.current?.emit('undo', { room: roomRef.current }); };
  const redo = () => { play('undo'); socket.current?.emit('redo', { room: roomRef.current }); };
  const startRound = () => { setError(''); socket.current?.emit('start_round', { room: roomRef.current }); };
  const savePicture = () => void shareCard({ word: status.prompt ?? 'drawOff', winner: winner ?? null,
    left: { name: resultNameFor('left'), strokes: asTimed(histories.current.left.history.slice(0, histories.current.left.index + 1)), note: `${status.result?.leftVotes ?? 0} votes` },
    right: { name: resultNameFor('right'), strokes: asTimed(histories.current.right.history.slice(0, histories.current.right.index + 1)), note: `${status.result?.rightVotes ?? 0} votes` } });
  const streakOf = (id?: string) => id && streak?.playerId === id && streak.count > 1 ? `${streak.count} wins in a row` : '';

  if (joinFailed) return <SplitPage artist="right">
    <h1>That door’s locked.</h1>
    <p className="lede" role="alert">{error}</p>
    <div className="actions"><Link className="btn btn-main" to="/join">Try another code</Link><Link className="btn btn-soft" to="/create">Create a room</Link></div>
    <p className="aside-link"><Link className="text-link" to="/solo">Or draw today’s word now</Link></p>
  </SplitPage>;

  if (!displayName.trim()) return <SplitPage artist="right">
    <h1>{host ? `${host} wants to draw against you.` : 'What’s your name?'}</h1>
    <p className="lede">{host ? 'You both get the same word and sixty seconds. Then the votes come in.' : 'Your friends need to know who made that masterpiece.'}</p>
    <form className="stack" onSubmit={saveName} noValidate>
      <label htmlFor={nameId}>Your display name</label>
      <input id={nameId} value={nameDraft} maxLength={24} autoFocus autoComplete="nickname" placeholder="e.g. Nova" onChange={e => { setNameDraft(e.target.value); setError(''); }} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn btn-main" type="submit">Continue to room</button>
    </form>
  </SplitPage>;

  const waitingText = !left?.connected || !right?.connected ? 'Waiting for another artist to join.' : !hasJudge ? aiJudge ? 'Two is enough. The AI will judge, or invite friends to vote.' : 'Artists are ready. Invite a judge to vote!' : 'Everyone’s ready.';
  const notice = error || (!connected ? 'Trying to reconnect. Your seat is saved briefly.' : status.phase === 'lobby' ? (forfeitWinner ? `${forfeit?.find(change => change.delta < 0)?.displayName ?? 'An artist'} left while the votes were coming in, so ${forfeitWinner.displayName} wins the round: +${forfeitWinner.delta} rating. ` : '') + waitingText : status.phase === 'drawing' ? role === 'judge' ? 'Watch the live strokes take shape. Voting opens when time is up.' : 'Draw the prompt! Your opponent can see your strokes live.' : status.phase === 'voting' ? role === 'judge' ? 'Press the drawing that deserves the crown.' : 'Pens down. The judges are voting on your drawings.' : status.phase === 'scoring' ? hasJudge ? 'Votes are locked. The AI judge is reviewing both drawings…' : 'Pens down. The AI judge is reviewing both drawings…' : status.result?.judged === false ? 'Nobody voted and the AI judge couldn’t compare the drawings, so this round doesn’t count.' : !hasJudge && status.result?.leftScore !== undefined ? `AI judge: ${status.result.leftScore}–${status.result.rightScore ?? 0}` : `${status.result?.leftVotes ?? 0}–${status.result?.rightVotes ?? 0} votes`);
  const aiScores = status.result?.leftReasoning && status.result.rightReasoning ? { left: status.result.leftScore ?? 0, right: status.result.rightScore ?? 0 } : null;
  const people = { left: voteStatus.leftVotes ?? 0, right: voteStatus.rightVotes ?? 0 };
  const verdict = status.result?.leftBy ? 'Nobody’s rating changes when an artist walks out.' : status.phase !== 'results' || status.result?.judged === false || decide({ people, ai: aiScores }) !== (status.result?.winner === 'tie' ? null : status.result?.winner) ? notice
    : explain({ people, ai: aiScores, names: { left: role === 'left' ? 'you' : resultNameFor('left'), right: role === 'right' ? 'you' : resultNameFor('right') }, judges: people.left + people.right === 1 ? 'The judge' : 'Judges' });

  const away = [left, right].find(artist => artist && !artist.connected);
  const leaveSheet = <LeaveSheet sheet={leaveDialog} text={status.phase === 'drawing' ? 'It ends for everyone, and your drawing is lost.' : 'You’ll lose this round.'} onLeave={() => leaveRoom(leavingTo.current)} />;

  if (status.phase === 'lobby' && !room) return <main className="finding">
    <Link className="page-brand" to="/" aria-label="Leave and go to the drawOff home page" onClick={askToLeave}><Brand /></Link>
    <div className="corner"><SoundSwitch /></div>
    <div className="finding-body">
      <h1>{error ? 'That didn’t work.' : 'Finding you a rival.'}</h1>
      <p className="lede" role="status">{error || (connected ? 'You’ll join the next open room.' : 'Connecting to the game…')}</p>
      <div className="actions"><Link className="btn btn-light" to="/" onClick={askToLeave}>Cancel</Link><Link className="text-link" to="/create" onClick={event => askToLeave(event, '/create')}>Create a private room</Link></div>
    </div>
  </main>;

  if (status.phase === 'lobby' && meanwhile) {
    const back = (event: MouseEvent) => { event.preventDefault(); setMeanwhile(null); };
    const rival = participants.find(person => person.role !== 'judge' && person.playerId !== playerId && person.connected)?.displayName;
    const bar = ready && <div className="arrival" role="status"><b>{autoIn > 0 ? `Your match starts in ${autoIn}.` : `${rival ?? 'Everyone'} is here.`}</b>{isHost ? <button className="btn btn-light" onClick={startRound}>Start the round</button> : <button className="btn btn-light" onClick={() => setMeanwhile(null)}>Go to the lobby</button>}</div>;
    return <>{meanwhile.kind === 'judge' ? <JudgeStream onLeave={back} />
      : <SoloRound key={`${meanwhile.slug}-${meanwhile.round}`} slug={meanwhile.slug} onLeave={back} onAgain={slug => setMeanwhile({ kind: 'solo', slug, round: meanwhile.round + 1 })} />}{bar}</>;
  }

  if (status.phase === 'lobby') return <main className="lobby" key="lobby">
    <Link className="page-brand" to="/" aria-label="Leave and go to the drawOff home page" onClick={askToLeave}><Brand /></Link>
    <div className="corner"><SoundSwitch /><button className="btn-leave" onClick={askToLeave}>Leave</button></div>
    <section className="split-ground seats" aria-label="Artists">{(['left', 'right'] as const).map(side => {
      const artist = side === 'left' ? left : right;
      return <div key={side} className={`seat seat-${side}${artist ? '' : ' is-open'}`}>
        <h2 style={{ ['--long' as string]: Math.max(1, ...(artist?.displayName ?? '').split(' ').map(word => word.length / 9)) }}>{artist?.displayName ?? 'Open seat'}</h2>
        <p>{artist ? [artist.id === socketId && 'You', artist.isHost && 'Host', !artist.connected && 'Reconnecting', typeof artist.rating === 'number' && `${artist.rating} rating`, artist.score ? points(artist.score) : '', streakOf(artist.playerId)].filter(Boolean).map(note => <span key={String(note)}>{note}</span>) : <span>Waiting for an artist</span>}</p>
      </div>;
    })}</section>
    <section className="lobby-desk">
      <div className="lobby-start">
        <p role="status" aria-live="polite" className={error ? 'is-error' : undefined}>{error || [forfeitWinner ? '' : news, notice].filter(Boolean).join(' ')}</p>
        {ready && !isHost && role === 'judge' && <p>You’ll judge this one.</p>}
        {ready ? isHost ? <button className="btn btn-main" onClick={startRound}>{autoIn > 0 ? `Start now, or in ${autoIn}` : startLabel}</button> : <p className="lobby-soon">{autoIn > 0 ? `Starting in ${autoIn}` : participants.find(person => person.isHost)?.warmingUp ? `${participants.find(person => person.isHost)?.displayName} is warming up, and knows you’re here` : `Waiting for ${participants.find(person => person.isHost)?.displayName ?? 'the host'} to start`}</p>
          : <div className="actions"><button className="btn btn-main" onClick={() => { setMeanwhile({ kind: 'solo', slug: upNext.slug, round: 0 }); }}>Draw {upNext.word} while you wait</button><button className="btn btn-soft" onClick={() => { setMeanwhile({ kind: 'judge' }); }}>Judge a duel</button></div>}
      </div>
      <div className="lobby-invite">
        <h3>Invite friends</h3>
        <button className="room-code" onClick={copyInvite} aria-label={`Room code ${formatRoomCode(room)}. Copy invite link`}>{formatRoomCode(room)}</button>
        <button className="btn btn-soft" onClick={copyInvite}>{copied ? 'Invite copied' : 'Copy invite link'}</button>
      </div>
      <div className="lobby-judges">
        <h3>Judges</h3>
        {judges.some(person => person.connected) ? <ul>{judges.filter(person => person.connected).map(person => <li key={person.id}><b>{person.displayName}</b><span>{[person.id === socketId && 'You', person.isHost && 'Host', person.score ? points(person.score) : ''].filter(Boolean).join(', ')}</span></li>)}</ul> : <p>{aiJudge ? 'Nobody yet, so the AI will judge.' : 'Nobody yet. You need at least one.'}</p>}
        <p className="lobby-room">Room for {Math.max(0, capacity - present)} more.</p>
      </div>
    </section>
  </main>;

  const detail = [role && (role === 'judge' ? 'Judge' : 'Artist'), over && playerScore > 0 && points(playerScore), over && typeof myRating === 'number' && `${myRating} rating`].filter(Boolean).map(note => <span key={String(note)}>{note}</span>);
  const announcement = error ? error : away && inRound ? `${away.displayName} lost connection. Their seat and drawing are saved while they come back.` : status.phase === 'results' ? over ? [verdict, status.result?.blank && typeof myRating === 'number' ? 'A canvas was left blank, so ratings stay put.' : '', status.result?.leftBy ? '' : news].filter(Boolean).join(' ') : '' : notice;
  const iAmDone = done.includes(playerId);
  const onwardRival = participants.find(person => person.playerId !== playerId && onward.includes(person.playerId ?? ''))?.displayName;
  const castVote = (side: Side) => { if (role !== 'judge' || status.phase !== 'voting' || !connected || seconds === 0 || vote === side) return; socket.current?.emit('cast_vote', { room: roomRef.current, vote: side }); setVote(side); };
  const otherDone = participants.some(person => person.role !== 'judge' && person.playerId !== playerId && done.includes(person.playerId ?? ''));
  return <main key="game" className={`game phase-${status.phase} as-${role === 'judge' ? 'judge' : 'artist'}`} data-winner={winner}>
    <GameBar title={status.phase === 'results' ? resultText : status.phase === 'voting' ? `${status.prompt}: who did it better?` : status.prompt ?? 'Get ready'} note={announcement} problem={Boolean(error) || !connected || Boolean(away && inRound)}
      clock={status.phase === 'results' || status.phase === 'scoring' ? null : seconds} late={status.phase === 'drawing' && drawingOpen && seconds <= 10} detail={detail} onLeave={askToLeave} />
    {status.phase === 'results' && <div className={`result-actions${over ? '' : ' is-waiting'}`} inert={!over}>
      {role !== 'judge' && <button className="btn btn-main" disabled={onward.includes(playerId)} onClick={startRound}>{onward.includes(playerId) ? 'Waiting for your rival' : 'Next round'}</button>}
      <button className="btn btn-soft" onClick={savePicture}>Save the picture</button>
      <span>{winner && streakOf(resultArtistFor(winner)?.playerId) && `${resultNameFor(winner)}: ${streakOf(resultArtistFor(winner)?.playerId)}`}</span>
      <span>{onwardRival && role !== 'judge' ? `${onwardRival} is ready.` : `Back to the lobby in ${seconds}`}</span>
    </div>}
    <section className="split-ground boards">{(['left', 'right'] as const).map(side => <article key={side} className={`board board-${side}${role === side ? ' is-mine' : ''}${winner ? winner === side ? ' is-winner' : ' is-loser' : ''}`}>
      <div className="board-heading"><h2>{status.phase === 'results' ? resultNameFor(side) : nameFor(side)}{role === side && <small>You</small>}</h2>
        {status.phase === 'results' && !over && revealed >= .5 && people.left + people.right > 0 && <b className="board-votes">{people[side]}<small>{people[side] === 1 ? 'vote' : 'votes'}</small></b>}
        {status.phase === 'results' && over && (ratingFor(side) ? <b className="board-votes">{ratingFor(side)!.delta >= 0 ? '+' : '−'}{Math.abs(ratingFor(side)!.delta)}</b> : <span>{points(resultScoreFor(side))}</span>)}
      </div>
      <div className={`board-paper${role === 'judge' && status.phase === 'voting' ? ' is-pickable' : ''}${vote === side && status.phase === 'voting' ? ' is-picked' : ''}`} onClick={() => castVote(side)}>{winner === side && <Crown />}{reactions.filter(item => item.side === side).map(item => <span className="reaction" key={item.key} style={{ left: `${14 + (item.key * 37) % 60}%` }}>{REACTIONS[item.word]}</span>)}
      <canvas ref={el => { canvases.current[side] = el; }} aria-label={`${nameFor(side)} drawing canvas`} style={{ touchAction: role === side ? 'none' : 'pan-y' }} onContextMenu={e => e.preventDefault()} onPointerDown={e => { if (!canDraw || role !== side || active.current || seconds === 0 || (e.button !== 0 && e.button !== 2)) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); active.current = { side, pointer: e.pointerId, strokeId: crypto.randomUUID(), previewPointIndex: 0, stroke: { type: e.button === 2 ? 'eraser' : brush.tool, colour: brush.colour, width: brush.width, points: [canvasPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())] } }; sendPreview(e.timeStamp, true); paint(side); }} onPointerMove={e => { const drawing = active.current; if (!drawing || drawing.pointer !== e.pointerId || drawing.side !== side) return; const from = drawing.stroke.points.at(-1); if (drawing.stroke.points.length < 5000) drawing.stroke.points.push(canvasPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())); const to = drawing.stroke.points.at(-1); if (from && to) scratch(Math.hypot(to.x - from.x, to.y - from.y), e.timeStamp - lastMoveAt.current, drawing.stroke.type === 'eraser'); lastMoveAt.current = e.timeStamp; sendPreview(e.timeStamp); paint(side); }} onPointerUp={e => { if (active.current?.pointer === e.pointerId) finish(); }} onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(true)} /></div>
      {status.phase === 'drawing' && role === side && <DrawingTools brush={brush} onBrush={setBrush} onUndo={undo} onRedo={redo} disabled={!canDraw || iAmDone} done={iAmDone} onDone={() => { if (histories.current[side].index < 0) { setHint('Draw something first. Then you can be done.'); return; } setHint(''); socket.current?.emit('artist_done', { room: roomRef.current, done: !iAmDone }); }} />}
      {status.phase === 'drawing' && role === side && (hint || iAmDone || otherDone) && <p className="board-note" role="status">{hint ? hint : iAmDone ? 'Waiting for your rival to finish.' : 'Your rival is done. Finish when you’re ready.'}</p>}
      {role === 'judge' && status.phase === 'drawing' && drawingOpen && <div className="reactions" role="group" aria-label={`Tell ${nameFor(side)} what you think`}>{REACTIONS.map((word, index) => <button key={word} type="button" onClick={() => socket.current?.emit('react', { room: roomRef.current, side, word: index })}>{word}</button>)}</div>}
      {role === 'judge' && status.phase === 'voting' && <button className="btn btn-vote" disabled={!connected || seconds === 0} aria-pressed={vote === side} onClick={() => castVote(side)}>{vote === side ? 'Your pick' : `Vote for ${nameFor(side)}`}</button>}
      {status.phase === 'results' && (aiReasoningFor(side) || status.result?.rated) && <div className="board-verdict">
        {aiReasoningFor(side) && <AiVerdict score={aiScoreFor(side) ?? 0} at={Math.max(0, (revealed - .72) / .28)} over={over} comment={aiReasoningFor(side)} marks={status.result?.[side === 'left' ? 'leftMarks' : 'rightMarks']} />}
        {status.result?.rated && over && <p className="rating-change">{(change => change ? <>Rating {change.before} → <strong>{change.rating}</strong></> : 'Updating rating…')(ratingFor(side))}</p>}
      </div>}
    </article>)}</section>
    {status.phase === 'voting' && <p className="game-foot" role="status">{typeof voteStatus.connectedVotes === 'number' && typeof voteStatus.eligibleVoters === 'number' ? `${voteStatus.connectedVotes} of ${voteStatus.eligibleVoters} judge${voteStatus.eligibleVoters === 1 ? '' : 's'} voted.` : `${voteStatus.votesCast} judge vote${voteStatus.votesCast === 1 ? '' : 's'} cast.`}</p>}
    {status.phase === 'drawing' && status.prompt && !drawingOpen && <Countdown word={status.prompt} startsAt={status.startsAt ?? 0} lead={role === 'judge' ? `You’re judging. ${nameFor('left')} and ${nameFor('right')} draw` : undefined} />}
    {leaveSheet}
  </main>;
}
