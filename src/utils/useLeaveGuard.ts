import { useEffect, useRef } from 'react';

/** While `active`, the browser's Back button asks first instead of dropping the player out. */
export function useLeaveGuard(active: boolean, onAttempt: () => void) {
    const attempt = useRef(onAttempt);
    useEffect(() => { attempt.current = onAttempt; });
    useEffect(() => {
        if (!active) return;
        const arm = () => window.history.pushState({ ...window.history.state, guarded: true }, '', window.location.href);
        const back = () => { arm(); attempt.current(); };
        const unload = (event: BeforeUnloadEvent) => event.preventDefault();
        arm();
        window.addEventListener('popstate', back);
        window.addEventListener('beforeunload', unload);
        return () => {
            window.removeEventListener('popstate', back);
            window.removeEventListener('beforeunload', unload);
            // Still on the same page: take the extra step out again. After a navigation it is already behind us.
            if (window.history.state?.guarded) window.history.back();
        };
    }, [active]);
}
