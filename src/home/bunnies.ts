/**
 * The two sample drawings on the home page, as brush strokes on the game's
 * own 1000 x 750 canvas. Each stroke knows which part of the round it was
 * drawn in, so a drawing can be shown at any second.
 */
type Point = [x: number, y: number, penLifted?: boolean];
interface Stroke { colour: string; width: number; points: Point[]; length: number; from: number; to: number; path?: Path2D }

const ruler = document.createElementNS('http://www.w3.org/2000/svg', 'path');
const stroke = (colour: string, width: number, points: Point[], length: number): Stroke => ({ colour, width, points, length, from: 0, to: 1 });

/** A line along an SVG path. */
const S = (colour: string, width: number, d: string): Stroke => {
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
const O = (colour: string, width: number, x: number, y: number, rx: number, ry: number, turn = 0, wobble = 0): Stroke => {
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
const F = (colour: string, width: number, x: number, y: number, rx: number, ry: number, turn = 0, gap = .62): Stroke => {
    const points: Point[] = [];
    const w = rx - width / 2;
    const h = ry - width / 2;
    let side = 1;
    for (let v = -h; v <= h; v += width * gap) {
        const reach = w * Math.sqrt(Math.max(0, 1 - (v / h) ** 2));
        for (const u of [-side * reach, side * reach]) points.push([x + u * Math.cos(turn) - v * Math.sin(turn), y + u * Math.sin(turn) + v * Math.cos(turn)]);
        side = -side;
    }
    return stroke(colour, width, points, points.length * 84);
};

const D = (colour: string, width: number, x: number, y: number): Stroke => stroke(colour, width, [[x, y], [x + .5, y]], 30);

const tan = '#d8a06a', dk = '#3a2350', pk = '#f39ab4', or = '#f0762b', gr = '#3f9d5a', id = '#4338ca', rz = '#b5164a';

export const nova: Stroke[] = [F(tan,34,432,160,46,128,-.12),
  F(tan,34,560,158,46,128,.14),
  F(tan,40,497,335,142,116),
  O(dk,9,432,160,50,132,-.12),
  O(dk,9,560,158,50,132,.14),
  F(tan,40,497,335,146,120),
  S(dk,9,'M392 262C330 330 352 440 497 452C642 440 664 330 602 262'),
  D(dk,30,444,330),
  D(dk,30,552,330),
  S(dk,9,'M482 374L514 374L498 392ZM498 392L498 408M498 408Q478 428 460 412M498 408Q518 428 536 412'),
 F(tan,40,497,578,160,142),
  S(dk,9,'M408 442C330 500 318 690 400 712L598 712C678 690 668 500 588 442'),
  F('#f6dfc4',34,497,600,88,92),
  D('#fff',9,450,323),
  D('#fff',9,558,323),
  F(pk,26,432,166,24,86,-.12,.8),
  F(pk,26,560,164,24,86,.14,.8),
  S(dk,5,'M400 372L318 360M402 390L322 402M594 372L676 360M592 390L674 402'),
  F(pk,18,398,382,26,14),
  F(pk,18,598,382,26,14),
 F(or,24,712,560,40,96,.5),
  S('#a8430f',7,'M728 512L752 524M704 556L728 568M682 602L700 611'),
  S(gr,14,'M762 480Q766 430 800 410M762 480Q790 446 832 448M762 480Q742 446 750 412'),
  S(dk,9,'M606 520Q660 520 690 556'),
  S(dk,9,'M392 520Q420 570 452 560'),
  S(gr,16,'M70 716L110 672L132 716L170 664L196 716L240 684L262 716M716 716L756 676L786 716L826 662L852 716L900 676L930 716'),
  F('#ffc93c',34,160,150,64,64),
  S('#ffc93c',12,'M160 58L160 34M252 150L280 150M226 86L246 66M94 86L74 66M68 150L42 150M226 214L244 234M94 214L74 234')];
export const pip: Stroke[] = [S(id,14,'M420 268C330 190 300 60 352 40C420 30 450 160 466 250'),
  S(id,14,'M548 250C560 130 610 28 668 52C712 82 660 128 742 166'),
  O(id,14,506,360,150,122,.05,.04),
  S(rz,17,'M408 306L476 336M606 296L540 334'),
  D('#141232',34,452,360),
  D('#141232',26,560,356),
  S(id,10,'M494 392L522 390L508 406Z'),
  S('#141232',9,'M440 424Q506 462 578 416'),
  S('#141232',7,'M494 442L494 476L510 476L511 444M511 476L528 474L528 440'),
 S(id,14,'M508 484C500 540 516 580 506 628'),
  F(rz,30,420,582,74,86,.35,.75),
  S(id,14,'M506 628L440 712L410 706M506 628L572 712L604 704'),
  S(id,14,'M506 530L648 520'),
  S(id,14,'M506 534L392 470L372 492'),
  S('#7a7f9c',24,'M676 560L700 452L790 240'),
  S(rz,15,'M648 440L742 484'),
  S('#2b2d3f',20,'M676 560L694 484'),
  S('#d8dcf2',8,'M716 442L786 262'),
  F(id,28,398,650,28,26),
  S(or,30,'M790 668L826 656M862 640L900 622'),
  S(gr,10,'M912 616L946 588M912 616L952 612'),
  S(or,14,'M752 676L766 672'),
  S(or,15,'M142 262Q74 236 74 296Q76 350 142 334L142 302L112 302M168 340L168 250Q226 250 220 280Q214 300 170 298L226 340M250 340L250 250Q308 250 302 280Q296 300 252 298L308 340'),
  S('#141232',6,'M340 392L250 372M344 412L254 424M668 388L756 370')];

for (const drawing of [nova, pip]) {
    const effort = (item: Stroke) => Math.sqrt(item.length) + 3;
    const total = drawing.reduce((sum, item) => sum + effort(item), 0);
    let time = 0;
    for (const item of drawing) {
        item.from = time / total;
        time += effort(item);
        item.to = time / total;
    }
}

/** Only the faces, for the close-up. Sun, grass and trail arrive with the full drawing. */
export const novaFace = nova.slice(0, -3);
/** Nova's sun on its own, so it can leave when a narrow screen has no room for it. */
export const novaSun = nova.slice(-2);
export const novaGround = nova.slice(0, -2);
export const pipFace = pip.slice(0, 14);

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
