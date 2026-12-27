import { Link, useNavigate } from 'react-router-dom';
import { useEffect, useId, useRef, useState, type FormEvent, type JSX } from 'react';
import { StatsPanel } from "../components/statsPanel";
import { HowToPlay } from "../components/tutorial"
import { News } from "../components/news";
import { Leaderboard } from "../components/leaderboard";
import { audioManager } from "../utils/audioManager";

export default function Home(): JSX.Element {
    const navigate = useNavigate();
    const nameId = useId(); const nameInput = useRef<HTMLInputElement>(null);
    const [displayName, setDisplayName] = useState(() => localStorage.getItem('drawoff-display-name') ?? '');
    const [error, setError] = useState('');

    useEffect(() => {
        audioManager.preload();
        audioManager.startHomeBgm();
        const unlockBgm = () => audioManager.startHomeBgm();
        window.addEventListener('pointerdown', unlockBgm, { once: true });
        window.addEventListener('keydown', unlockBgm, { once: true });
        return () => {
            window.removeEventListener('pointerdown', unlockBgm);
            window.removeEventListener('keydown', unlockBgm);
            audioManager.stopHomeBgm();
        };
    }, []);

    const enter = (path: string, findMatch = false) => { const name = displayName.trim().replace(/\s+/g, ' ');
        if (name.length < 2 || name.length > 24) { setError('Add a display name (2–24 characters) before playing.'); nameInput.current?.focus(); return; }
        localStorage.setItem('drawoff-display-name', name);
        if (findMatch) sessionStorage.setItem('drawoff-find-match', '1'); else sessionStorage.removeItem('drawoff-find-match');
        audioManager.play('navigate'); navigate(path); };
    const submitMatchmaking = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); enter('/game', true); };

    return (
        <main className="home-shell">
            {/* Floating Swords! */}
            <div className="home-sword home-sword-left" aria-hidden="true">
                {/* Left Sword */}
                <img src="/sword.png" alt="" />
            </div><div className="home-sword home-sword-right" aria-hidden="true"><img src="/sword.png" alt="" /></div>
            <form className="home-card" aria-labelledby="home-title" onSubmit={submitMatchmaking}><p className="eyebrow">A tiny social drawing duel</p><h1 id="home-title">draw<span>Off</span></h1><p className="home-tagline">Draw fast. Vote out the trash.</p>
                <label htmlFor={nameId}>What should we call you?</label><input ref={nameInput} id={nameId} value={displayName} maxLength={24} autoComplete="nickname" placeholder="Your display name" onChange={e => { setDisplayName(e.target.value); setError(''); }} aria-describedby={error ? 'home-name-error' : undefined} />
                {error && <p id="home-name-error" className="form-error" role="alert">{error}</p>}<div className="home-actions"><button className="primary-action" type="submit">Find a match</button><button className="secondary-action" type="button" onClick={() => enter('/create')}>Create private room</button><Link className="text-action" to="/join" onClick={() => audioManager.play('navigate')}>I have a room code →</Link></div><p className="home-note">No account, no download. Public matches are rated and can show your name on the leaderboard.</p><a className="text-action" href="/duel.html">See how a round works →</a>
            </form><Leaderboard /><div className="home-extras"><HowToPlay /><News /><StatsPanel /></div>
        </main>
    )
};
