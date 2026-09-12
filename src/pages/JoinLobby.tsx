import { useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isValidRoomCode, normaliseRoomId } from '../utils/roomCode';

const NAME_KEY = 'drawoff-display-name';
function cleanCode(value: string) { return value.replace(/\s+/g, ' '); }

export default function JoinLobby(): JSX.Element {
    const navigate = useNavigate();
    const nameId = useId();
    const codeId = useId();
    const [displayName, setDisplayName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
    const [roomCode, setRoomCode] = useState('');
    const [error, setError] = useState('');

    useEffect(() => { document.title = 'Join a room · drawOff'; }, []);
    const joinRoom = (event: FormEvent) => {
        event.preventDefault();
        const name = displayName.trim().replace(/\s+/g, ' ');
        const code = roomCode;
        if (name.length < 2 || name.length > 24) return setError('Choose a display name between 2 and 24 characters.');
        if (!isValidRoomCode(code)) return setError('Enter a valid room code using letters, numbers, dashes, or underscores.');
        localStorage.setItem(NAME_KEY, name);
        sessionStorage.removeItem('drawoff-room');
        navigate(`/game/${normaliseRoomId(code)}`);
    };
    
    return (
        <main className="entry-shell"><section className="entry-card" aria-labelledby="join-title">
            <Link className="back-link" to="/">← Back to drawOff</Link><p className="eyebrow">Private room</p>
            <h1 id="join-title">Join the canvas</h1><p className="entry-copy">Bring a room code and a name. We’ll save your name on this device for next time.</p>
            <form onSubmit={joinRoom} noValidate>
                <label htmlFor={nameId}>Your display name</label>
                <input id={nameId} value={displayName} maxLength={24} autoComplete="nickname" placeholder="e.g. Nova" onChange={e => { setDisplayName(e.target.value); setError(''); }} />
                <label htmlFor={codeId}>Room code</label>
                <input id={codeId} className="room-code-input" value={roomCode} autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="ABCD 1234" onChange={e => { setRoomCode(cleanCode(e.target.value)); setError(''); }} aria-describedby={error ? 'join-error' : undefined} />
                {error && <p id="join-error" className="form-error" role="alert">{error}</p>}
                <button className="primary-action" type="submit">Join room</button>
            </form>
        </section></main>
    );
};
