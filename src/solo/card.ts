import { toImage } from './paint';
import type { TimedStroke } from './words';

type Side = 'left' | 'right';
interface CardSide { name: string; strokes: TimedStroke[]; note?: string }
interface Card { word: string; left: CardSide; right: CardSide; winner?: Side | null }

const SIZE = 1080, MIDDLE = SIZE / 2, SLANT = 34;
const CROWN = 'M34 158L16 48L92 104L150 18L208 104L284 48L266 158Z';

export function drawCrown(context: CanvasRenderingContext2D, x: number, y: number, width: number) {
    const crown = new Path2D(CROWN), scale = width / 300;
    context.save(); context.translate(x, y); context.rotate(-.1); context.scale(scale, scale); context.translate(-150, -90);
    context.lineJoin = 'round'; context.fillStyle = '#ffc93c'; context.fill(crown); context.strokeStyle = '#1b1840'; context.lineWidth = 14; context.stroke(crown); context.restore();
}

/** One square picture of the whole duel, for group chats. */
async function render({ word, left, right, winner }: Card): Promise<Blob> {
    await document.fonts.load('800 60px "Schibsted Grotesk"');
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIZE;
    const context = canvas.getContext('2d')!;
    const half = (side: Side, colour: string) => {
        context.beginPath();
        if (side === 'left') { context.moveTo(0, 0); context.lineTo(MIDDLE + SLANT, 0); context.lineTo(MIDDLE - SLANT, SIZE); context.lineTo(0, SIZE); }
        else { context.moveTo(SIZE, 0); context.lineTo(MIDDLE + SLANT, 0); context.lineTo(MIDDLE - SLANT, SIZE); context.lineTo(SIZE, SIZE); }
        context.fillStyle = colour; context.fill();
    };
    half('left', '#b5164a'); half('right', '#c9c1ff');
    context.strokeStyle = '#f7f7ff'; context.lineWidth = 8; context.beginPath(); context.moveTo(MIDDLE + SLANT, -10); context.lineTo(MIDDLE - SLANT, SIZE + 10); context.stroke();
    const write = (text: string, x: number, y: number, size: number, colour: string, width: number) => {
        let fit = size;
        do { context.font = `800 ${fit}px "Schibsted Grotesk", sans-serif`; fit -= 3; } while (context.measureText(text).width > width && fit > 16);
        context.fillStyle = colour; context.fillText(text, x, y);
    };
    context.letterSpacing = '-2px';
    context.fillStyle = '#f7f7ff'; context.fillRect(60, 60, SIZE - 120, 130); context.textAlign = 'center';
    write(word, MIDDLE, 150, 76, '#1b1840', SIZE - 180); context.textAlign = 'left';
    for (const [side, item] of [['left', left], ['right', right]] as const) {
        const wins = winner === side, width = wins ? 510 : 430, x = side === 'left' ? 40 : SIZE - 40 - width, y = 520 - width * .375;
        context.save(); context.translate(x + width / 2, y + width * .375); context.rotate(side === 'left' ? -.03 : .03);
        context.drawImage(toImage(item.strokes, 1000), -width / 2, -width * .375, width, width * .75); context.restore();
        if (wins) drawCrown(context, x + width / 2, y - 26, 170);
        const colour = side === 'left' ? '#ffffff' : '#1b1840', edge = side === 'left' ? 56 : MIDDLE + 40;
        write(item.name, edge, 850, 60, colour, 420);
        if (item.note) write(item.note, edge, 910, 38, colour, 420);
    }
    write(location.host, 56, 1020, 36, '#ffffff', 420);
    write('Who drew it better?', MIDDLE + 40, 1020, 36, '#1b1840', 430);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('no image')), 'image/png'));
}

/** Opens the phone's share sheet when there is one, and downloads otherwise. */
export async function shareCard(card: Card): Promise<'shared' | 'saved' | 'cancelled'> {
    const file = new File([await render(card)], `drawoff-${card.word.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`, { type: 'image/png' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return 'shared'; } catch { return 'cancelled'; }
    }
    const link = document.createElement('a'); link.href = URL.createObjectURL(file); link.download = file.name; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    return 'saved';
}
