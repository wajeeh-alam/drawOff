import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

const NAME_KEY = 'drawoff-display-name';
const makeRoomId = () => `game_${crypto.getRandomValues(new Uint32Array(1))[0].toString(36).toUpperCase().slice(0, 7)}`;

export default function CreateLobby() {
    const navigate = useNavigate(); const nameId = useId();
    const [displayName, setDisplayName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
    const [error, setError] = useState('');
    useEffect(() => { document.title = 'Create a room · drawOff'; }, []);
    const createRoom = (event: FormEvent) => { event.preventDefault(); const name = displayName.trim().replace(/\s+/g, ' ');
        if (name.length < 2 || name.length > 24) return setError('Choose a display name between 2 and 24 characters.');
        localStorage.setItem(NAME_KEY, name); sessionStorage.removeItem('drawoff-room'); navigate(`/game/${makeRoomId()}`); };
    return <main className="entry-shell"><section className="entry-card" aria-labelledby="create-title">
        <Link className="back-link" to="/">← Back to drawOff</Link><p className="eyebrow">Your table</p><h1 id="create-title">Create a private room</h1>
        <p className="entry-copy">You’ll be host. Share the invite once you’re in the lobby, then start when your artists and judges have arrived.</p>
        <form onSubmit={createRoom} noValidate><label htmlFor={nameId}>Your display name</label>
            <input id={nameId} value={displayName} maxLength={24} autoFocus autoComplete="nickname" placeholder="e.g. Nova" onChange={e => { setDisplayName(e.target.value); setError(''); }} aria-describedby={error ? 'create-error' : undefined} />
            {error && <p id="create-error" className="form-error" role="alert">{error}</p>}<button className="primary-action" type="submit">Create private room</button>
        </form>
    </section></main>;
};
