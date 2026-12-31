import { useEffect, useRef } from 'react';

/*
 * One extra history entry, shared by every guard on the page. Rounds can hand
 * over to each other (a warm-up to a live match), so the entry is only taken
 * out once nobody needs it, and that step back is never mistaken for a press
 * of the Back button.
 */
let holders = 0;
let unwinding = false;
const isGuarded = () => Boolean((window.history.state as { guarded?: boolean } | null)?.guarded);
const arm = () => { if (!isGuarded()) window.history.pushState({ ...window.history.state, guarded: true }, '', window.location.href); };
function release() {
    // After a navigation the entry is already behind us and can stay there.
    if (holders > 0 || unwinding || !isGuarded()) return;
    unwinding = true;
    window.addEventListener('popstate', () => { unwinding = false; if (holders > 0) arm(); }, { once: true, capture: true });
    window.history.back();
}

/** While `active`, the browser's Back button asks first instead of dropping the player out. */
export function useLeaveGuard(active: boolean, onAttempt: () => void) {
    const attempt = useRef(onAttempt);
    useEffect(() => { attempt.current = onAttempt; });
    useEffect(() => {
        if (!active) return;
        holders += 1;
        if (!unwinding) arm();
        const back = () => { if (isGuarded()) return; arm(); attempt.current(); };
        const unload = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('popstate', back);
        window.addEventListener('beforeunload', unload);
        return () => {
            holders -= 1;
            window.removeEventListener('popstate', back);
            window.removeEventListener('beforeunload', unload);
            window.setTimeout(release, 0);
        };
    }, [active]);
}
