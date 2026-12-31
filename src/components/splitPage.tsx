import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { nova, novaGround, pip } from '../home/bunnies';
import { paintDrawing } from '../home/strokes';
import { Brand } from './brand';
import { SoundSwitch } from './soundSwitch';

const DRAWINGS = {
    left: { strokes: nova, span: 780, centre: 500 },
    right: { strokes: pip, span: 1000, centre: 505 },
};
const DRAW_MS = 1400;

/** One artist's side with their drawing, and a paper side for the visitor. The same picture the home page ends on. */
export function SplitPage({ artist, children }: { artist: 'left' | 'right'; children: ReactNode }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');
        if (!element || !context) return;
        const { strokes, span, centre } = DRAWINGS[artist];
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const start = performance.now();
        let job = 0;
        const paint = (progress: number) => {
            const ratio = Math.min(2, devicePixelRatio || 1);
            const width = element.clientWidth, height = element.clientHeight;
            if (element.width !== width * ratio || element.height !== height * ratio) { element.width = width * ratio; element.height = height * ratio; }
            // On phones the picture is a wide strip: keep it clear of the logo.
            const strip = width > height;
            const scale = Math.min(width / span, height * (strip ? .78 : .84) / 750);
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, width, height);
            context.translate(width * (strip ? .66 : .5), height * (strip ? .5 : .53));
            context.scale(scale, scale);
            context.translate(-centre, -375);
            paintDrawing(context, strip && artist === 'left' ? novaGround : strokes, progress);
        };
        const frame = (now: number) => {
            const progress = calm ? 1 : Math.min(1, (now - start) / DRAW_MS);
            paint(progress);
            job = progress < 1 ? requestAnimationFrame(frame) : 0;
        };
        job = requestAnimationFrame(frame);
        const resize = new ResizeObserver(() => { if (!job) paint(1); });
        resize.observe(element);
        return () => { cancelAnimationFrame(job); resize.disconnect(); };
    }, [artist]);

    return (
        <main className={`split-page is-${artist}`}>
            <Link className="page-brand" to="/" aria-label="drawOff home"><Brand /></Link>
            <div className="corner"><SoundSwitch /></div>
            <div className="split-page-art"><canvas ref={canvas} aria-hidden="true" /></div>
            <section className="split-page-body">{children}</section>
        </main>
    );
}
