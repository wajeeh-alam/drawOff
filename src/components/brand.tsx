/** The logo is a small split of its own: one half per artist, with Pip's crooked ears on the O. */
export function Brand() {
    return (
        <span className="brand">
            <span className="brand-draw">draw</span>
            <span className="brand-off">
                <svg viewBox="0 0 30 24" aria-hidden="true"><path className="brand-ear" d="M9 23C3 15 2 3 6 2.500C11 2 12 14 12.500 22" /><path className="brand-ear brand-ear-bent" d="M17 22C17 12 19 3 23 3.500C27 4 24 9 28 11" /></svg>
                Off
            </span>
        </span>
    );
}
