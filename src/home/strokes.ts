/** Tools for drawing by hand in code: every stroke is a brush path on the game's 1000 x 750 canvas. */
export type Point = [x: number, y: number, penLifted?: boolean];
export interface Stroke { colour: string; width: number; points: Point[]; length: number; from: number; to: number; path?: Path2D; /** Set on filled ellipses, so they can be redrawn as outlines. */ ellipse?: [x: number, y: number, rx: number, ry: number, turn: number] }

const ruler = document.createElementNS('http://www.w3.org/2000/svg', 'path');
const stroke = (colour: string, width: number, points: Point[], length: number): Stroke => ({ colour, width, points, length, from: 0, to: 1 });

/** A line along an SVG path. */
export const S = (colour: string, width: number, d: string): Stroke => {
    ruler.setAttribute('d', d);
    const length = ruler.getTotalLength();
    const steps = Math.max(2, Math.ceil(length / 7));
    const points: Point[] = [];
    for (let i = 0; i <= steps; i++) {
        const { x, y } = ruler.getPointAtLength(length * i / steps);
        const previous = points.at(-1);
        points.push([x, y, !!previous && Math.hypot(x - previous[0], y - previous[1]) > 12]);
    }
    return stroke(colour, width, points, length);
};

/** A hand-drawn ellipse outline that overlaps slightly where it closes. */
export const O = (colour: string, width: number, x: number, y: number, rx: number, ry: number, turn = 0, wobble = 0): Stroke => {
    const points: Point[] = [];
    for (let i = 0; i <= 67; i++) {
        const angle = i / 64 * Math.PI * 2 - 1.7;
        const size = 1 + wobble * Math.sin(angle * 3 + x) + i * .0004;
        const u = Math.cos(angle) * rx * size;
        const v = Math.sin(angle) * ry * size;
        points.push([x + u * Math.cos(turn) - v * Math.sin(turn), y + u * Math.sin(turn) + v * Math.cos(turn)]);
    }
    return stroke(colour, width, points, 3.2 * (rx + ry));
};

/** An ellipse filled the way people fill: one fat brush going back and forth. */
export const F = (colour: string, width: number, x: number, y: number, rx: number, ry: number, turn = 0, gap = .62): Stroke => {
    const points: Point[] = [];
    const w = rx - width / 2;
    const h = ry - width / 2;
    let side = 1;
    for (let v = -h; v <= h; v += width * gap) {
        const reach = w * Math.sqrt(Math.max(0, 1 - (v / h) ** 2));
        for (const u of [-side * reach, side * reach]) points.push([x + u * Math.cos(turn) - v * Math.sin(turn), y + u * Math.sin(turn) + v * Math.cos(turn)]);
        side = -side;
    }
    return { ...stroke(colour, width, points, points.length * 84), ellipse: [x, y, rx, ry, turn] };
};

export const D = (colour: string, width: number, x: number, y: number): Stroke => stroke(colour, width, [[x, y], [x + .5, y]], 30);

/** Spreads the strokes over the round, longer ones taking longer. */
export function timed(drawing: Stroke[]): Stroke[] {
    const effort = (item: Stroke) => Math.sqrt(item.length) + 3;
    const total = drawing.reduce((sum, item) => sum + effort(item), 0);
    let time = 0;
    for (const item of drawing) {
        item.from = time / total;
        time += effort(item);
        item.to = time / total;
    }
    return drawing;
}

/** Paints a drawing as it looked after `progress` (0 to 1) of the round. */
export function paintDrawing(context: CanvasRenderingContext2D, drawing: Stroke[], progress: number) {
    context.lineCap = context.lineJoin = 'round';
    for (const item of drawing) {
        const part = Math.min(1, (progress - item.from) / (item.to - item.from));
        if (part <= 0) return;
        context.strokeStyle = item.colour;
        context.lineWidth = item.width;
        const line = part >= 1 && item.path ? item.path : new Path2D();
        if (line !== item.path) {
            const count = part >= 1 ? item.points.length : Math.max(2, Math.ceil(item.points.length * part));
            for (let i = 0; i < count; i++) {
                const [x, y, lifted] = item.points[i];
                if (i === 0 || lifted) line.moveTo(x, y); else line.lineTo(x, y);
            }
            if (part >= 1) item.path = line;
        }
        context.stroke(line);
    }
}
