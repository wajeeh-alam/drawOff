import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Brand } from './brand';
import { SoundSwitch } from './soundSwitch';

interface Props { title: string; note?: ReactNode; problem?: boolean; clock?: number | null; late?: boolean; detail?: ReactNode; onLeave: (event: MouseEvent) => void; leaveLabel?: string }
/** The one bar every playing screen shares: logo, what is happening, time, sound, and the way out. */
export function GameBar({ title, note, problem, clock, late, detail, onLeave, leaveLabel = 'Leave' }: Props) {
    return (
        <header className="game-bar">
            <Link className="page-brand" to="/" aria-label="Leave and go to the drawOff home page" onClick={onLeave}><Brand /></Link>
            <div className="game-prompt"><h1>{title}</h1>{note && <p role="status" aria-live="polite" className={problem ? 'is-error' : undefined}>{note}</p>}</div>
            <div className="game-side">
                {detail && <small>{detail}</small>}
                {typeof clock === 'number' && <b className={`game-clock${late ? ' is-late' : ''}`} key={late ? clock : 'clock'}>{clock}</b>}
                <SoundSwitch />
                <button className="btn-leave" type="button" onClick={onLeave}>{leaveLabel}</button>
            </div>
        </header>
    );
}
