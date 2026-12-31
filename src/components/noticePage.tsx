import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Brand } from './brand';
import { SoundSwitch } from './soundSwitch';

/** A full page with one thing to say and somewhere to go next. */
export const NoticePage = ({ children }: { children: ReactNode }) => (
    <main className="notice-page">
        <Link className="page-brand" to="/" aria-label="drawOff home"><Brand /></Link>
        <div className="corner"><SoundSwitch /></div>
        {children}
    </main>
);
