import type { Stroke } from '../types/canvas.types';
import { houseDrawing } from './house';
import type { GhostDrawing, TimedStroke } from './words';

const WIDTH = 1000, HEIGHT = 750;
/** Paths of whole strokes. A stroke still being drawn has more points than its cached path. */
const finished = new WeakMap<TimedStroke, { path: Path2D; points: number }>();

/** Every stroke of a ghost, wherever it came from. */
export const strokesOf = (drawing: GhostDrawing, slug: string): TimedStroke[] => drawing.strokes ?? houseDrawing(slug, drawing.id === 'nova' ? 'nova' : 'pip');
/** Live-round strokes carry no times; they count as already drawn. */
export const asTimed = (strokes: Stroke[]): TimedStroke[] => strokes.map(stroke => ({ type: stroke.type === 'eraser' ? 'eraser' : 'brush', colour: stroke.colour, width: stroke.width, from: 0, to: 0, points: stroke.points.map(({ x, y }) => [x, y]) }));
export const lengthOf = (strokes: TimedStroke[]) => strokes.reduce((end, stroke) => Math.max(end, stroke.to), 0);

/** Paints a drawing as it looked `now` milliseconds into its round. */
export function paintStrokes(context: CanvasRenderingContext2D, strokes: TimedStroke[], now = Infinity) {
    context.lineCap = context.lineJoin = 'round';
    for (const stroke of strokes) {
        if (now < stroke.from) continue;
        const part = stroke.to <= stroke.from ? 1 : Math.min(1, (now - stroke.from) / (stroke.to - stroke.from));
        const known = part >= 1 ? finished.get(stroke) : undefined;
        let path = known?.points === stroke.points.length ? known.path : undefined;
        if (!path) {
            path = new Path2D();
            const count = Math.max(1, Math.ceil(stroke.points.length * part));
            for (let i = 0; i < count; i++) {
                const [x, y, lifted] = stroke.points[i];
                if (i === 0 || lifted) path.moveTo(x, y); else path.lineTo(x, y);
            }
            if (count === 1) path.lineTo(stroke.points[0][0] + .1, stroke.points[0][1]);
            if (part >= 1) finished.set(stroke, { path, points: stroke.points.length });
        }
        context.globalCompositeOperation = stroke.type === 'eraser' ? 'destination-out' : 'source-over';
        context.strokeStyle = stroke.colour; context.lineWidth = stroke.width;
        context.stroke(path);
    }
    context.globalCompositeOperation = 'source-over';
}

/** Fits the canvas to its box and paints into it. */
export function paintCanvas(canvas: HTMLCanvasElement, strokes: TimedStroke[], now = Infinity) {
    const ratio = Math.min(2, devicePixelRatio || 1);
    const width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, width, height);
    context.setTransform(width / WIDTH, 0, 0, height / HEIGHT, 0, 0);
    paintStrokes(context, strokes, now);
}

/** The drawing on paper, as a small image for the AI judge. */
export function toImage(strokes: TimedStroke[], width = 640): HTMLCanvasElement {
    const layer = document.createElement('canvas'), paper = document.createElement('canvas');
    layer.width = paper.width = width; layer.height = paper.height = width * .75;
    const ink = layer.getContext('2d')!, sheet = paper.getContext('2d')!;
    ink.scale(width / WIDTH, width / WIDTH); paintStrokes(ink, strokes);
    sheet.fillStyle = '#f7f7ff'; sheet.fillRect(0, 0, paper.width, paper.height); sheet.drawImage(layer, 0, 0);
    return paper;
}
export const toBase64 = (strokes: TimedStroke[]) => toImage(strokes).toDataURL('image/jpeg', .85).split(',')[1];
