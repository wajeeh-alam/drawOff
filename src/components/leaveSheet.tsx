import type { RefObject } from 'react';

interface Props { sheet: RefObject<HTMLDialogElement | null>; title?: string; text: string; onLeave: () => void }
/** Asked before anything is lost. Staying is the easy answer. */
export function LeaveSheet({ sheet, title = 'Leave this round?', text, onLeave }: Props) {
    return (
        <dialog className="leave-sheet" ref={sheet} aria-labelledby="leave-title">
            <h2 id="leave-title">{title}</h2><p>{text}</p>
            <div className="actions"><button className="btn btn-main" autoFocus onClick={() => sheet.current?.close()}>Keep playing</button><button className="btn btn-soft" onClick={() => { sheet.current?.close(); onLeave(); }}>Leave</button></div>
        </dialog>
    );
}
