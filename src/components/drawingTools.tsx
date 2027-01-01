import { Redo2, Undo2 } from 'lucide-react';
import { useEffect } from 'react';
import type { Brush } from '../types/canvas.types';

const COLOURS = [['Ink', '#1b1840'], ['Indigo', '#4338ca'], ['Blue', '#4a9be0'], ['Green', '#3f9d5a'], ['Yellow', '#ffc93c'], ['Orange', '#f0762b'], ['Red', '#d7263d'], ['Pink', '#f39ab4'], ['Brown', '#8a4b2a'], ['Tan', '#d8a06a'], ['Grey', '#9a98b5'], ['White', '#ffffff']] as const;

interface Props { brush: Brush; onBrush: (brush: Brush) => void; onUndo: () => void; onRedo: () => void; disabled: boolean; done?: boolean; onDone?: () => void }
export function DrawingTools({ brush, onBrush, onUndo, onRedo, disabled, done, onDone }: Props) {
    const { tool, colour, width } = brush;
    useEffect(() => {
        const keys = (event: KeyboardEvent) => {
            if (event.target instanceof HTMLInputElement && event.target.type === 'text') return;
            const key = event.key.toLowerCase();
            if ((event.metaKey || event.ctrlKey) && (key === 'z' || key === 'y')) {
                event.preventDefault();
                if (disabled) return;
                if (key === 'y' || event.shiftKey) onRedo(); else onUndo();
            } else if (!event.metaKey && !event.ctrlKey && !event.altKey && (key === 'b' || key === 'e')) onBrush({ ...brush, tool: key === 'b' ? 'brush' : 'eraser' });
        };
        window.addEventListener('keydown', keys);
        return () => window.removeEventListener('keydown', keys);
    });
    const known = COLOURS.some(([, value]) => value === colour);
    return (
        <div className="tools" role="group" aria-label="Drawing tools">
            <div className="tool-colours" role="group" aria-label="Colour">
                {COLOURS.map(([name, value]) => <button key={value} type="button" aria-label={name} title={name} aria-pressed={tool === 'brush' && colour === value} onClick={() => onBrush({ ...brush, tool: 'brush', colour: value })}><i style={{ background: value }} /></button>)}
                <label className={`tool-custom${known ? '' : ' is-on'}`} title="Any colour"><input aria-label="Any other colour" type="color" value={colour} onChange={event => onBrush({ ...brush, tool: 'brush', colour: event.target.value })} /></label>
            </div>
            <div className="tool-switch"><button type="button" aria-pressed={tool === 'brush'} onClick={() => onBrush({ ...brush, tool: 'brush' })}>Brush</button><button type="button" aria-pressed={tool === 'eraser'} onClick={() => onBrush({ ...brush, tool: 'eraser' })}>Eraser</button></div>
            <label className="tool-size"><span aria-hidden="true"><i style={{ width: Math.max(4, width * .4), height: Math.max(4, width * .4), background: tool === 'eraser' ? 'transparent' : colour }} /></span><input aria-label="Brush size" type="range" min="3" max="70" value={width} onChange={event => onBrush({ ...brush, width: Number(event.target.value) })} /></label>
            <div className="tool-history"><button type="button" aria-label="Undo" title="Undo" disabled={disabled} onClick={onUndo}><Undo2 size={20} /></button><button type="button" aria-label="Redo" title="Redo" disabled={disabled} onClick={onRedo}><Redo2 size={20} /></button></div>
            {onDone && <button type="button" className="tool-done" aria-pressed={done} disabled={disabled && !done} onClick={onDone}>{done ? 'Keep drawing' : 'I’m done'}</button>}
        </div>
    );
}
