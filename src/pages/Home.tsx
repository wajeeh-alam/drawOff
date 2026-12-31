import { memo, useEffect, useId, useRef, useState, type FormEvent, type JSX } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Leaderboard } from '../components/leaderboard';
import { News } from '../components/news';
import { StatsPanel } from '../components/statsPanel';
import { mountSplitScene } from '../home/splitScene';
import { audioManager } from '../utils/audioManager';
import '../home/home.css';

const NAME_KEY = 'drawoff-display-name';
const OPENED_KEY = 'drawoff-home-opened';
const cleanName = (value: string) => value.trim().replace(/\s+/g, ' ');
const isValidName = (value: string) => value.length >= 2 && value.length <= 24;

/** Rendered once per side in that side's colour. The scene clips both along the edge, so words change colour where it passes. */
const Words = memo(function Words({ side }: { side: 'left' | 'right' }) {
    const copy = side === 'right';
    const Title = copy ? 'div' : 'h1', Line = copy ? 'div' : 'h2';
    const tabIndex = copy ? -1 : undefined;
    return (
        <div className={`split-words split-words-${side}`} aria-hidden={copy || undefined}>
            <span className="split-brand">drawOff</span>
            <nav className="split-nav" aria-label="Rooms"><Link to="/create" tabIndex={tabIndex}>Private room</Link><Link to="/join" tabIndex={tabIndex}>Join with a code</Link></nav>
            <Title className="split-title" data-scene="-1 .5"><span><i>Draw fast. </i></span><span><i>Vote out </i></span><span><i>the trash.</i></span></Title>
            <Line className="split-line" data-scene=".95 2.15">Both artists got “Bunny.”</Line>
            <div className="split-number" data-scene=".95 2.15"><b data-text="clock">60</b></div>
            <Line className="split-line" data-scene="2.35 3.45" data-text="vote">Fifteen seconds. Press a side.</Line>
            <div className="split-number" data-scene="2.35 4.05"><small>Nova</small><b data-text="left-votes">0</b></div>
            <div className="split-number split-number-right" data-scene="2.35 4.05"><small>Pip</small><b data-text="right-votes">0</b></div>
            <Line className="split-line" data-scene="3.55 4.05">The AI judge votes too.</Line>
            <Line className="split-line" data-scene="4.35 5.1" data-text="winner">Nova takes it.</Line>
            <p className="split-lead" data-scene="4.35 5.1">Public matches are rated. Everyone starts at 1000, and three rated rounds put you in the running for the top ten.</p>
        </div>
    );
});

interface PlayFormProps { name: string; onName: (name: string) => void; onPlay: (name: string) => void; startOpen: boolean }

/** Starts as one Play button and grows into the name field. Returning players find their name already in it. */
function PlayForm({ name, onName, onPlay, startOpen }: PlayFormProps) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const [open, setOpen] = useState(startOpen);
    const [error, setError] = useState('');
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!open) { setOpen(true); input.current?.focus({ preventScroll: true }); return; }
        const cleaned = cleanName(name);
        if (!isValidName(cleaned)) { setError('Your name needs 2 to 24 characters.'); input.current?.focus({ preventScroll: true }); return; }
        onPlay(cleaned);
    };
    return (
        <form className={`split-form${open ? ' is-open' : ''}`} onSubmit={submit} noValidate>
            <label htmlFor={id}>Your display name</label>
            <input ref={input} id={id} value={name} maxLength={24} autoComplete="nickname" placeholder="Your name" tabIndex={open ? undefined : -1}
                aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={event => { onName(event.target.value); setError(''); }} />
            <button type="submit">{open ? 'Find a match' : 'Play'}</button>
            {error && <p id={`${id}-error`} role="alert">{error}</p>}
        </form>
    );
}

export default function Home(): JSX.Element {
    const navigate = useNavigate();
    const track = useRef<HTMLDivElement>(null);
    const scene = useRef<ReturnType<typeof mountSplitScene> | null>(null);
    const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
    const [known] = useState(() => isValidName(cleanName(name)));
    const [opening] = useState(() => !sessionStorage.getItem(OPENED_KEY) && !matchMedia('(prefers-reduced-motion: reduce)').matches);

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

    useEffect(() => {
        document.title = 'drawOff: draw fast, vote out the trash';
        document.documentElement.classList.add('on-home');
        const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        const previousTheme = theme?.content ?? '';
        if (theme) theme.content = '#b5164a';
        const mounted = mountSplitScene(track.current!, opening);
        scene.current = mounted;
        const opened = setTimeout(() => sessionStorage.setItem(OPENED_KEY, '1'), 2000);
        return () => {
            clearTimeout(opened);
            mounted.destroy();
            document.documentElement.classList.remove('on-home');
            if (theme) theme.content = previousTheme;
            // The next page is short; do not open it scrolled to its end.
            window.scrollTo({ top: 0, behavior: 'instant' });
        };
    }, [opening]);

    const play = (displayName: string) => {
        localStorage.setItem(NAME_KEY, displayName);
        sessionStorage.setItem('drawoff-find-match', '1');
        audioManager.play('navigate');
        navigate('/game');
    };
    const changeName = (value: string) => {
        setName(value);
        // Create and Join read the saved name, so it carries over to them too.
        if (isValidName(cleanName(value))) localStorage.setItem(NAME_KEY, cleanName(value));
    };
    const form = { name, onName: changeName, onPlay: play };

    return (
        <main className={`split-home${opening ? ' is-opening' : ''}`}>
            <div className="split-track" ref={track}>
                <div className="split-stage">
                    <canvas role="img" aria-label="One bunny drawn by two artists: Nova’s half is neat, Pip’s half is angry and holds a sword." />
                    <Words side="left" /><Words side="right" />
                    <div className="split-ui split-start" data-scene="-1 .5"><PlayForm {...form} startOpen={known} /></div>
                    <p className="split-ui split-cue" data-scene="-1 .4">Press a side to pull it</p>
                    <div className="split-ui split-end" data-scene="5.5 99">
                        <h2>Beat that.</h2>
                        <PlayForm {...form} startOpen />
                        <div className="split-links"><Link to="/create">Private room for up to 8</Link><Link to="/join">I have a code</Link></div>
                        <p>No account, no download. Two players are enough: the AI can judge.</p>
                    </div>
                    <div className="split-keys"><button type="button" onClick={() => scene.current?.vote('left')}>Vote for Nova</button><button type="button" onClick={() => scene.current?.vote('right')}>Vote for Pip</button></div>
                </div>
            </div>
            <div className="split-more">
                <Leaderboard />
                <div className="split-aside"><StatsPanel /><News /></div>
                <footer><span>Nova, Pip and their votes are a sample round.</span><a href="/duel.html">Watch a full round</a><a href="https://github.com/wajeeh-alam/drawOff">GitHub</a></footer>
            </div>
        </main>
    );
}
