import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { houseDrawing } from '../solo/house';
import { paintCanvas } from '../solo/paint';
import { SOLO_WORDS } from '../solo/words';

/* Only the house artists' drawings: strangers' drawings are not checked by anyone before they would land here. */
const PICKS = ['rocket', 'ice-cream', 'cactus'];

function Mini({ slug }: { slug: string }) {
    const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const paint = () => { if (left.current) paintCanvas(left.current, houseDrawing(slug, 'nova')); if (right.current) paintCanvas(right.current, houseDrawing(slug, 'pip')); };
        const resize = new ResizeObserver(paint);
        if (left.current) resize.observe(left.current);
        return () => resize.disconnect();
    }, [slug]);
    const word = SOLO_WORDS.find(entry => entry.slug === slug)?.word;
    return <Link className="mini-duel" to={`/d/house-${slug}`}><span aria-hidden="true"><canvas ref={left} /><canvas ref={right} /></span><b>{word}: who did it better?</b></Link>;
}

export const MoreDuels = () => <div className="mini-duels">{PICKS.map(slug => <Mini key={slug} slug={slug} />)}</div>;
