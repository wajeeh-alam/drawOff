import { useEffect, useState } from 'react';

/** Runs from 0 to 1 while a result is being built up. Any tap or key finishes it. */
export function useReveal(milliseconds: number, key: unknown): number {
    const [state, setState] = useState({ key, at: 0 });
    useEffect(() => {
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, start = performance.now(), listeners = new AbortController();
        let job = 0, skipped = calm;
        const frame = (now: number) => {
            const at = skipped ? 1 : Math.min(1, Math.max(0, (now - start) / milliseconds));
            setState({ key, at });
            if (at < 1) job = requestAnimationFrame(frame);
        };
        job = requestAnimationFrame(frame);
        for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => { skipped = true; }, { signal: listeners.signal });
        return () => { cancelAnimationFrame(job); listeners.abort(); };
    }, [milliseconds, key]);
    return state.key === key ? state.at : 0;
}
