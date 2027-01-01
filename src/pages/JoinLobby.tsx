import { useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { SplitPage } from '../components/splitPage';
import { isValidRoomCode, normaliseRoomId } from '../utils/roomCode';

const NAME_KEY = 'drawoff-display-name';
/** Takes a typed code or a whole pasted invite link. */
const cleanCode = (value: string) => {
    const code = (/\/game\/([^/?#\s]+)/.exec(value)?.[1]?.replace(/^game_/i, '') ?? value).replace(/\s+/g, ' ');
    return code.replace(/\s/g, '').length <= 8 ? code.toUpperCase() : code;
};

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
        if (code.replace(/\s/g, '').length < 6) return setError('Room codes have six letters and numbers.');
        if (!isValidRoomCode(code)) return setError('Room codes have six letters and numbers. You can also paste the invite link.');
        localStorage.setItem(NAME_KEY, name);
        sessionStorage.removeItem('drawoff-room');
        navigate(`/game/${normaliseRoomId(code)}`);
    };

    return (
        <SplitPage artist="right">
            <h1>Join a room.</h1>
            <p className="lede">Type the code, or paste the invite link.</p>
            <form className="stack" onSubmit={joinRoom} noValidate>
                <label htmlFor={codeId}>Room code</label>
                <input id={codeId} className="room-code-input" value={roomCode} autoFocus autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="ABC 234" onChange={e => { setRoomCode(cleanCode(e.target.value)); setError(''); }} aria-describedby={error ? 'join-error' : undefined} />
                <label htmlFor={nameId}>Your display name</label>
                <input id={nameId} value={displayName} maxLength={24} autoComplete="nickname" placeholder="e.g. Nova" onChange={e => { setDisplayName(e.target.value); setError(''); }} />
                {error && <p id="join-error" className="form-error" role="alert">{error}</p>}
                <button className="btn btn-main" type="submit">Join room</button>
            </form>
            <p className="aside-link"><Link className="text-link" to="/create">Create a room instead</Link></p>
        </SplitPage>
    );
}
