import { Redo2, Undo2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import { Brand } from '../components/brand';
import { SplitPage } from '../components/splitPage';
import type { Stroke, Tool } from '../types/canvas.types';
import { canvasPoint, redrawCanvas } from '../utils/canvasUtils';
import { getPlayerKey } from '../utils/playerKey';
import { formatRoomCode } from '../utils/roomCode';

type Side = 'left' | 'right';
type Role = Side | 'judge';
type Phase = 'lobby' | 'drawing' | 'voting' | 'scoring' | 'results';
type ScoreEntry = { playerId: string; displayName: string; score: number };
type RatingChange = { playerId: string; displayName: string; before: number; rating: number; delta: number };
type ResultArtist = { playerId: string; displayName: string };
type Result = { winner: Side | 'tie'; leftVotes: number; rightVotes: number; displayUntil?: number; roundNumber?: number; leftArtist?: ResultArtist | null; rightArtist?: ResultArtist | null; scores?: ScoreEntry[]; leftScore?: number; rightScore?: number; leftReasoning?: string | null; rightReasoning?: string | null; aiError?: string | null; rated?: boolean; judged?: boolean; ratings?: RatingChange[] };
type Status = { phase: Phase; endsAt: number | null; prompt: string | null; result: Result | null; vote?: Side | null; roundNumber?: number; scores?: ScoreEntry[] };
type History = { history: Stroke[]; index: number };
type Preview = { stroke: Stroke; strokeId: string | null };
type VoteStatus = { votesCast: number; eligibleVoters: number; connectedVotes?: number; leftVotes?: number; rightVotes?: number };
type Participant = { id: string; playerId?: string; displayName: string; role: Role; score?: number; rating?: number | null; connected: boolean; isHost: boolean };
type LobbySnapshot = { roomId: string; capacity: number; aiJudge?: boolean; memberCount: number; connectedCount: number; hostId?: string; roundNumber?: number; scores?: ScoreEntry[]; participants: Participant[] };
const empty = (): History => ({ history: [], index: -1 });
const NAME_KEY = 'drawoff-display-name';
const PREVIEW_MS = 45;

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
  if (code === 'room_full') return 'This room is full. Ask the host for a new invite or try another room.';
  if (code === 'session_in_use') return 'This seat is already open in another tab. Close that tab, then try again.';
  if (code === 'invalid_room') return 'That room code doesn’t look right. Check the invite and try again.';
  return 'We couldn’t join that room. It may have expired—try a new invite.';
}

export default function Game() {
  const { roomId: routeRoom } = useParams();
  const navigate = useNavigate();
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
  const [colour, setColour] = useState('#4338ca');
  const [width, setWidth] = useState(6);
  const [tool, setTool] = useState<Tool>('brush');
  const socket = useRef<Socket | null>(null);
  const canvases = useRef<Record<Side, HTMLCanvasElement | null>>({ left: null, right: null });
  const histories = useRef<Record<Side, History>>({ left: empty(), right: empty() });
  const previews = useRef<Record<Side, Preview | null>>({ left: null, right: null });
  const active = useRef<{ side: Side; pointer: number; stroke: Stroke; strokeId: string; previewPointIndex: number } | null>(null);
  const lastPreviewAt = useRef(0);
  const nameId = useId();
  const canDraw = connected && status.phase === 'drawing' && (role === 'left' || role === 'right');
  const left = participants.find(p => p.role === 'left');
  const right = participants.find(p => p.role === 'right');
  const hasJudge = participants.some(person => person.role === 'judge' && person.connected);
  const canStart = isHost && status.phase === 'lobby' && Boolean(left?.connected && right?.connected && (hasJudge || aiJudge));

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
    if (!displayName.trim()) return;
    if (findMatchRequested) { sessionStorage.removeItem('drawoff-room'); sessionStorage.removeItem('drawoff-find-match'); }
    let sessionId = sessionStorage.getItem('drawoff-session');
    if (!sessionId) { sessionId = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join(''); sessionStorage.setItem('drawoff-session', sessionId); }
    const client = io({ auth: { sessionId, displayName, playerKey: getPlayerKey() } }); socket.current = client;
    const snapshot = (data: LobbySnapshot) => {
      setParticipants(data.participants ?? []); setCapacity(data.capacity ?? 5); setAiJudge(data.aiJudge === true);
      if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber);
      const mine = (data.participants ?? []).find(p => p.id === client.id) ?? (playerId ? (data.participants ?? []).find(p => p.playerId === playerId) : undefined);
      if (mine) { roleRef.current = mine.role; setRole(mine.role); setIsHost(mine.isHost); setPlayerId(mine.playerId ?? playerId); setPlayerScore(mine.score ?? 0); }
    };
    client.on('connect', () => {
      setError(''); setConnected(true); setSocketId(client.id ?? '');
      if (roomRef.current) client.emit('join_room', { roomId: roomRef.current, displayName });
      else client.emit('find_match', { displayName });
    });
    client.on('room_assigned', (data: { roomId: string; role: Role; capacity?: number; isHost?: boolean; playerId?: string; score?: number; roundNumber?: number }) => {
      roomRef.current = data.roomId; sessionStorage.setItem('drawoff-room', data.roomId); setRoom(data.roomId); roleRef.current = data.role; setRole(data.role); if (data.playerId) setPlayerId(data.playerId); if (typeof data.score === 'number') setPlayerScore(data.score); setCapacity(data.capacity ?? 5); setIsHost(Boolean(data.isHost)); if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setConnected(true);
    });
    client.on('room_snapshot', snapshot); client.on('lobby_state', snapshot);
    client.on('room_join_error', (data: { code?: string }) => { setConnected(false); setError(roomError(data.code)); });
    client.on('round_start_error', (data: { code?: string }) => {
      const messages: Record<string, string> = { not_host: 'Only the host can start this round.', need_artists: 'Waiting for both artists to be connected.', need_judge: 'Waiting for at least one judge to join.', not_in_lobby: 'This round is already underway.' };
      setError(messages[data.code ?? ''] ?? 'The round could not start. Try again in a moment.');
    });
    client.on('round_status', (data: Status) => { active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus(data); setVote(data.vote ?? null); paintAll(); });
    client.on('round_started', (data: { endsAt: number; prompt: string; roundNumber?: number; scores?: ScoreEntry[] }) => { setForfeit(null); active.current = null; previews.current = { left: null, right: null }; if (typeof data.roundNumber === 'number') setRoundNumber(data.roundNumber); setStatus(old => ({ ...old, phase: 'drawing', endsAt: data.endsAt, prompt: data.prompt, result: null, roundNumber: data.roundNumber ?? old.roundNumber, scores: data.scores ?? old.scores })); setVote(null); setVoteStatus(old => ({ ...old, votesCast: 0, connectedVotes: typeof old.connectedVotes === 'number' ? 0 : undefined, leftVotes: 0, rightVotes: 0 })); paintAll(); });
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

  useEffect(() => { const tick = () => setSeconds(status.endsAt ? Math.max(0, Math.ceil((status.endsAt - Date.now()) / 1000)) : 0); tick(); const timer = window.setInterval(tick, 250); return () => clearInterval(timer); }, [status.endsAt]);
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

  const finish = (cancel = false) => {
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
  const copyInvite = async () => { try { await navigator.clipboard.writeText(`${window.location.origin}/game/${room}`); setCopied(true); window.setTimeout(() => setCopied(false), 1800); } catch { setError('Could not copy automatically. Select the room code to share it.'); } };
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
  const resultText = !status.result ? '' : status.result.judged === false ? 'No verdict' : status.result.winner === 'tie' ? 'A glorious tie!' : `${resultNameFor(status.result.winner)} wins!`;
  const myRating = participants.find(person => person.playerId === playerId)?.rating;
  const ratingFor = (side: Side) => status.result?.ratings?.find(change => change.playerId === resultArtistFor(side)?.playerId);
  const forfeitWinner = forfeit?.find(change => change.delta > 0);
  const startLabel = roundNumber > 0 ? 'Start next round' : 'Start the drawOff';

  const winner = status.phase === 'results' && status.result?.judged !== false && status.result?.winner !== 'tie' ? status.result?.winner : undefined;
  const judges = participants.filter(person => person.role === 'judge');
  const points = (score?: number) => typeof score === 'number' ? `${score} point${score === 1 ? '' : 's'}` : '';
  const goTo = (event: MouseEvent, destination: string) => { event.preventDefault(); leaveRoom(destination); };
  const homeLink = <Link className="page-brand" to="/" aria-label="Leave and go to the drawOff home page" onClick={event => goTo(event, '/')}><Brand /></Link>;

  if (!displayName.trim()) return <SplitPage artist="right">
    <h1>What’s your name?</h1>
    <p className="lede">Your friends need to know who made that masterpiece.</p>
    <form className="stack" onSubmit={saveName} noValidate>
      <label htmlFor={nameId}>Your display name</label>
      <input id={nameId} value={nameDraft} maxLength={24} autoFocus autoComplete="nickname" placeholder="e.g. Nova" onChange={e => { setNameDraft(e.target.value); setError(''); }} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn btn-main" type="submit">Continue to room</button>
    </form>
  </SplitPage>;

  const waitingText = !left?.connected ? 'Waiting for the first artist…' : !right?.connected ? 'One more artist needed to begin.' : !hasJudge ? aiJudge ? 'Two is enough. The AI will judge, or invite friends to vote.' : 'Artists are ready. Invite a judge to vote!' : isHost ? 'Everyone’s ready. Start when you like.' : 'Everyone’s ready.';
  const notice = error || (!connected ? 'Trying to reconnect. Your seat is saved briefly.' : status.phase === 'lobby' ? (forfeitWinner ? `An artist left during judging. ${forfeitWinner.displayName} wins the round, +${forfeitWinner.delta} rating. ` : '') + waitingText : status.phase === 'drawing' ? role === 'judge' ? 'Watch the live strokes take shape. Voting opens when time is up.' : 'Draw the prompt! Your opponent can see your strokes live.' : status.phase === 'voting' ? 'Pick the drawing that deserves the crown.' : status.phase === 'scoring' ? hasJudge ? 'Votes are locked. The AI judge is reviewing both drawings…' : 'Pens down. The AI judge is reviewing both drawings…' : status.result?.judged === false ? 'Nobody voted and the AI judge couldn’t compare the drawings, so this round doesn’t count.' : !hasJudge && status.result?.leftScore !== undefined ? `AI judge: ${status.result.leftScore}–${status.result.rightScore ?? 0}` : `${status.result?.leftVotes ?? 0}–${status.result?.rightVotes ?? 0} votes`);

  if (status.phase === 'lobby' && !room) return <main className="finding">
    {homeLink}
    <div className="finding-body">
      <h1>{error ? 'That didn’t work.' : 'Finding you a rival.'}</h1>
      <p className="lede" role="status">{error || (connected ? 'You’ll join the next open room.' : 'Connecting to the game…')}</p>
      <div className="actions"><Link className="btn btn-light" to="/" onClick={event => goTo(event, '/')}>Cancel</Link><Link className="text-link" to="/create" onClick={event => goTo(event, '/create')}>Create a private room</Link></div>
    </div>
  </main>;

  if (status.phase === 'lobby') return <main className="lobby">
    {homeLink}
    <section className="split-ground seats" aria-label="Artists">{(['left', 'right'] as const).map(side => {
      const artist = side === 'left' ? left : right;
      return <div key={side} className={`seat seat-${side}${artist ? '' : ' is-open'}`}>
        <h2>{artist?.displayName ?? 'Open seat'}</h2>
        <p>{artist ? [artist.id === socketId && 'You', artist.isHost && 'Host', !artist.connected && 'Reconnecting', typeof artist.rating === 'number' && `${artist.rating} rating`, artist.score ? points(artist.score) : ''].filter(Boolean).map(note => <span key={String(note)}>{note}</span>) : <span>Waiting for an artist</span>}</p>
      </div>;
    })}</section>
    <section className="lobby-desk">
      <div className="lobby-invite">
        <h3>Room code</h3>
        <button className="room-code" onClick={copyInvite} aria-label={`Room code ${formatRoomCode(room)}. Copy invite link`}>{formatRoomCode(room)}</button>
        <button className="btn btn-soft" onClick={copyInvite}>{copied ? 'Invite copied' : 'Copy invite link'}</button>
      </div>
      <div className="lobby-judges">
        <h3>Judges <span>{participants.filter(person => person.connected).length} of {capacity} here</span></h3>
        {judges.length ? <ul>{judges.map(person => <li key={person.id}><b>{person.displayName}</b><span>{[person.id === socketId && 'You', person.isHost && 'Host', !person.connected && 'Reconnecting', person.score ? points(person.score) : ''].filter(Boolean).join(', ')}</span></li>)}</ul> : <p>{aiJudge ? 'No one yet. The AI will judge.' : 'No one yet. You need at least one.'}</p>}
      </div>
      <div className="lobby-start">
        <p role="status" aria-live="polite" className={error ? 'is-error' : undefined}>{notice}</p>
        {isHost ? <button className="btn btn-main" disabled={!canStart} onClick={() => { setError(''); socket.current?.emit('start_round', { room: roomRef.current }); }}>{canStart ? startLabel : !left?.connected || !right?.connected ? 'Waiting for artists' : 'Waiting for a judge'}</button> : <p>The host starts when everyone’s ready.</p>}
      </div>
    </section>
  </main>;

  return <main className={`game phase-${status.phase}`} data-winner={winner}>
    <header className="game-bar">
      {homeLink}
      <div className="game-prompt"><h1>{status.phase === 'results' ? resultText : status.prompt ?? 'Get ready'}</h1><p role="status" aria-live="polite" className={error || !connected ? 'is-error' : undefined}>{notice}</p></div>
      <div className="game-clock"><b className={status.phase === 'drawing' && seconds <= 10 ? 'is-late' : undefined}>{status.endsAt ? seconds : '–'}</b><small>{[role && (role === 'judge' ? 'Judge' : 'Artist'), playerScore > 0 && points(playerScore), typeof myRating === 'number' && `${myRating} rating`].filter(Boolean).map(note => <span key={String(note)}>{note}</span>)}</small></div>
    </header>
    <section className="split-ground boards">{(['left', 'right'] as const).map(side => <article key={side} className={`board board-${side}${role === side ? ' is-mine' : ''}`}>
      <div className="board-heading"><h2>{status.phase === 'results' ? resultNameFor(side) : nameFor(side)}{role === side && <small>You</small>}</h2>
        {status.phase === 'voting' && <b className="board-votes" aria-label={`${voteStatus[side === 'left' ? 'leftVotes' : 'rightVotes'] ?? 0} votes`}>{voteStatus[side === 'left' ? 'leftVotes' : 'rightVotes'] ?? 0}</b>}
        {status.phase === 'results' && <span>{points(resultScoreFor(side))}</span>}
      </div>
      <canvas ref={el => { canvases.current[side] = el; }} aria-label={`${nameFor(side)} drawing canvas`} style={{ touchAction: role === side ? 'none' : 'pan-y' }} onContextMenu={e => e.preventDefault()} onPointerDown={e => { if (!canDraw || role !== side || active.current || seconds === 0 || (e.button !== 0 && e.button !== 2)) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); active.current = { side, pointer: e.pointerId, strokeId: crypto.randomUUID(), previewPointIndex: 0, stroke: { type: e.button === 2 ? 'eraser' : tool, colour, width, points: [canvasPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())] } }; sendPreview(e.timeStamp, true); paint(side); }} onPointerMove={e => { const drawing = active.current; if (!drawing || drawing.pointer !== e.pointerId || drawing.side !== side) return; if (drawing.stroke.points.length < 5000) drawing.stroke.points.push(canvasPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())); sendPreview(e.timeStamp); paint(side); }} onPointerUp={e => { if (active.current?.pointer === e.pointerId) finish(); }} onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(true)} />
      {status.phase === 'drawing' && role === side && <div className="tools" role="group" aria-label="Drawing tools">
        <div className="tool-switch"><button aria-pressed={tool === 'brush'} onClick={() => setTool('brush')}>Brush</button><button aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}>Eraser</button></div>
        <label className="tool-colour" title="Colour"><input aria-label="Brush colour" type="color" value={colour} onChange={e => setColour(e.target.value)} /></label>
        <label className="tool-size"><span aria-hidden="true"><i style={{ width: Math.max(3, width * .7), height: Math.max(3, width * .7), background: tool === 'eraser' ? 'transparent' : colour }} /></span><input aria-label="Brush size" type="range" min="2" max="40" value={width} onChange={e => setWidth(Number(e.target.value))} /></label>
        <div className="tool-history"><button aria-label="Undo" title="Undo" disabled={!canDraw} onClick={() => socket.current?.emit('undo', { room: roomRef.current })}><Undo2 size={20} /></button><button aria-label="Redo" title="Redo" disabled={!canDraw} onClick={() => socket.current?.emit('redo', { room: roomRef.current })}><Redo2 size={20} /></button></div>
      </div>}
      {role === 'judge' && status.phase === 'voting' && <button className="btn btn-vote" disabled={!connected || seconds === 0} aria-pressed={vote === side} onClick={() => { socket.current?.emit('cast_vote', { room: roomRef.current, vote: side }); setVote(side); }}>{vote === side ? 'Your pick' : `Vote for ${nameFor(side)}`}</button>}
      {status.phase === 'results' && <div className="board-verdict">
        <p><strong>{aiReasoningFor(side) ? aiScoreFor(side) ?? '–' : '–'}</strong><span>AI score</span></p>
        <p>{aiReasoningFor(side) ?? 'No AI feedback for this drawing.'}</p>
        {status.result?.rated && <p className="rating-change">{(change => change ? <>Rating {change.before} → <strong>{change.rating}</strong> <span className={change.delta >= 0 ? 'rating-up' : 'rating-down'}>{change.delta >= 0 ? '+' : '−'}{Math.abs(change.delta)}</span></> : 'Updating rating…')(ratingFor(side))}</p>}
      </div>}
    </article>)}</section>
    {status.phase === 'voting' && <p className="game-foot" role="status">{typeof voteStatus.connectedVotes === 'number' && typeof voteStatus.eligibleVoters === 'number' ? `${voteStatus.connectedVotes} of ${voteStatus.eligibleVoters} judge${voteStatus.eligibleVoters === 1 ? '' : 's'} voted.` : `${voteStatus.votesCast} judge vote${voteStatus.votesCast === 1 ? '' : 's'} cast.`}</p>}
    {status.phase === 'results' && status.result?.aiError && <p className="game-foot" role="status">The AI judge couldn’t score this round.</p>}
  </main>;
}
