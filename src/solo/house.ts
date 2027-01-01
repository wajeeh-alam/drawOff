import { dk, gr, id, nova as bunnyByNova, or, pip as bunnyByPip, pk, rz, tan } from '../home/bunnies';
import { D, F, O, S, timed, type Stroke } from '../home/strokes';
import type { TimedStroke } from './words';

/**
 * The house artists have drawn every word, so nobody ever waits for an
 * opponent. Nova draws neatly. Pip draws the same thing in one pen, badly,
 * and makes it angry.
 */
const sun = '#ffc93c', brown = '#8a4b2a', sky = '#6fa8e8', pale = '#e3e0f4', cream = '#f6dfc4', leaf = '#3f9d5a', night = '#2b2d4f', mint = '#8fd3b0';
type Face = [x: number, y: number, size: number];

const NOVA: Record<string, { strokes: () => Stroke[]; face: Face }> = {
    sunflower: { face: [500, 285, .8], strokes: () => [
        S(gr, 22, 'M505 420C490 520 520 610 500 720'), F(leaf, 30, 596, 590, 88, 44, -.5), F(leaf, 30, 404, 640, 84, 42, .5),
        ...Array.from({ length: 12 }, (_, i) => { const a = i / 12 * Math.PI * 2; return F(sun, 34, 500 + Math.cos(a) * 168, 278 + Math.sin(a) * 168, 72, 42, a, .7); }),
        F(brown, 36, 500, 278, 114, 114), O(dk, 9, 500, 278, 118, 118, 0, .02), D(dk, 26, 462, 262), D(dk, 26, 540, 260), S(dk, 9, 'M456 308Q500 350 546 306')] },
    'birthday-cake': { face: [500, 500, .8], strokes: () => [
        S(pk, 96, 'M300 580L700 580'), S(pk, 96, 'M300 500L700 500'), S(cream, 84, 'M370 392L630 392'), S(rz, 26, 'M262 452Q300 500 340 456Q380 506 420 456Q460 506 500 456Q540 506 580 456Q620 506 660 456Q700 500 738 452'),
        S(dk, 9, 'M252 450L252 630L748 630L748 450Z'), S(dk, 9, 'M326 450L326 350L674 350L674 450'), S(sky, 20, 'M400 340L400 250'), S(sun, 20, 'M500 340L500 240'), S(gr, 20, 'M600 340L600 250'),
        D(or, 34, 400, 222), D(or, 34, 500, 210), D(or, 34, 600, 222), S(dk, 9, 'M200 660Q500 690 800 660'), D(sun, 22, 330, 560), D(sky, 22, 430, 590), D(sun, 22, 540, 560), D(sky, 22, 650, 590)] },
    snowman: { face: [500, 200, .55], strokes: () => [
        F(pale, 40, 500, 575, 172, 138), F(pale, 38, 498, 372, 120, 104), F(pale, 34, 500, 205, 86, 80), O(sky, 12, 500, 575, 178, 144, 0, .02), O(sky, 12, 498, 372, 126, 108, 0, .03), O(sky, 12, 500, 205, 92, 84, 0, .02),
        S(night, 30, 'M404 138L596 132'), S(night, 60, 'M452 96L548 92'), D(night, 22, 470, 190), D(night, 22, 530, 188), S(or, 22, 'M500 212L584 228L502 230'), S(rz, 30, 'M414 280Q500 320 588 276M568 296L600 392'),
        S(brown, 13, 'M388 352L262 270M300 295L286 242M612 352L744 286M700 308L728 340'), D(night, 20, 498, 360), D(night, 20, 500, 410), S(sky, 10, 'M160 160L160 200M140 180L180 180M820 130L820 170M800 150L840 150M850 420L850 460M830 440L870 440')] },
    rocket: { face: [500, 330, .6], strokes: () => [
        S(pale, 150, 'M500 250L500 470'), F(rz, 30, 500, 150, 62, 74), S(id, 13, 'M500 62C386 190 386 400 420 530L580 530C614 400 614 190 500 62Z'), F(sky, 26, 500, 300, 48, 48), O(id, 12, 500, 300, 52, 52),
        S(rz, 32, 'M414 430L326 566L424 524M586 430L674 566L576 524'), S(or, 36, 'M456 570L436 668M500 570L500 716M544 570L566 668'), S(sun, 16, 'M480 568L474 632M520 568L526 636'),
        S(sun, 12, 'M200 170L200 214M178 192L222 192M790 300L790 344M768 322L812 322M240 470L240 504M223 487L257 487M770 110L770 144M753 127L787 127')] },
    bear: { face: [500, 300, 1], strokes: () => [
        F(brown, 34, 380, 170, 66, 62), F(brown, 34, 620, 170, 66, 62), F(brown, 42, 500, 300, 178, 152), F(brown, 42, 500, 590, 190, 140), F(tan, 30, 500, 352, 82, 62), F(tan, 34, 500, 610, 108, 86),
        O(dk, 10, 500, 300, 184, 158, 0, .02), S(dk, 10, 'M330 520C290 620 320 700 380 724L620 724C680 700 710 620 670 520'), D(dk, 32, 436, 270), D(dk, 32, 564, 270), F(dk, 18, 500, 330, 28, 20), S(dk, 9, 'M500 348L500 372M500 372Q478 396 456 380M500 372Q522 396 544 380'), D('#fff', 9, 442, 263), D('#fff', 9, 570, 263), F(pk, 20, 380, 172, 34, 32), F(pk, 20, 620, 172, 34, 32)] },
    lighthouse: { face: [500, 400, .55], strokes: () => [
        S(pale, 110, 'M500 260L500 580'), S(rz, 56, 'M440 330L560 330'), S(rz, 60, 'M432 450L568 450'), S(rz, 64, 'M424 570L576 570'), S(dk, 9, 'M434 250L406 610L594 610L566 250Z'), F(sun, 26, 500, 205, 44, 40), S(dk, 9, 'M446 250L446 170L554 170L554 250'), S(rz, 30, 'M438 160L500 104L562 160'),
        S(sun, 18, 'M430 200L200 130M430 222L180 240M570 200L800 130M570 222L820 240'), F(brown, 34, 500, 648, 220, 52), S(sky, 18, 'M60 690Q110 660 160 690T260 690T360 700M640 700Q690 668 740 690T840 690T940 690')] },
    penguin: { face: [500, 250, .7], strokes: () => [
        F(night, 44, 500, 420, 170, 270), F('#ffffff', 40, 500, 480, 110, 190), F('#ffffff', 28, 450, 258, 50, 52), F('#ffffff', 28, 550, 258, 50, 52), O(night, 9, 500, 480, 114, 194), D(night, 28, 458, 262), D(night, 28, 542, 262), F(or, 22, 500, 316, 44, 26),
        S(night, 46, 'M340 360Q250 450 268 540M660 360Q750 450 732 540'), F(or, 26, 430, 698, 66, 26), F(or, 26, 570, 698, 66, 26), F(rz, 28, 712, 420, 54, 86), S(dk, 9, 'M672 356Q708 330 752 360M680 440L748 440')] },
    'hot-air-balloon': { face: [500, 260, 1], strokes: () => [
        F(rz, 44, 500, 260, 210, 210), F(sun, 36, 500, 260, 116, 206), F(rz, 30, 500, 260, 42, 204), O(dk, 10, 500, 260, 214, 214, 0, .015), S(dk, 8, 'M360 420L440 580M640 420L560 580M460 470L470 580M540 470L530 580'), S(brown, 80, 'M462 624L538 624'), S(dk, 9, 'M426 582L436 676L564 676L574 582Z'),
        S(sky, 26, 'M120 200Q150 150 200 180Q250 150 270 200M740 520Q770 470 820 500Q870 470 890 520'), S(sky, 10, 'M130 330L160 316L190 330M830 300L860 286L890 300')] },
    sailboat: { face: [500, 560, .6], strokes: () => [
        F(cream, 36, 590, 330, 84, 160, -.12), F(pk, 34, 412, 360, 56, 120, .2), S(dk, 9, 'M510 130L510 500M526 140Q720 330 716 490L526 490ZM494 200Q352 360 344 490L494 490Z'), S(brown, 70, 'M330 556L680 556'), S(brown, 50, 'M380 606L630 606'), S(dk, 9, 'M268 516L742 516L660 640L352 640Z'), S(rz, 22, 'M510 126L586 104L510 84'),
        S(sky, 20, 'M60 660Q110 626 160 660T260 660T360 666M640 666Q690 630 740 660T840 660T940 660'), S(sky, 16, 'M120 712Q170 684 220 712T320 712T420 712T520 712T620 712T720 712T820 712'), F(sun, 32, 160, 150, 62, 62)] },
    cactus: { face: [500, 330, .7], strokes: () => [
        S(leaf, 150, 'M500 200L500 520'), S(leaf, 70, 'M430 400L300 400L300 280'), S(leaf, 70, 'M570 350L700 350L700 220'), S('#2c7a43', 9, 'M470 170L470 500M530 170L530 500M300 270L300 390M700 210L700 340'), S('#ffffff', 7, 'M430 240L410 230M430 320L408 324M572 260L594 250M574 460L596 468M500 220L500 204M500 420L500 404M266 320L250 314M736 270L752 262'),
        F(pk, 24, 500, 122, 50, 38), S(or, 110, 'M420 600L580 600'), S(or, 60, 'M440 676L560 676'), S(dk, 9, 'M360 540L640 540L600 716L400 716ZM346 540L346 580L654 580L654 540'), D(dk, 24, 466, 320), D(dk, 24, 534, 320), S(dk, 8, 'M470 356Q500 380 530 356')] },
    'ice-cream': { face: [500, 300, .75], strokes: () => [
        S(tan, 90, 'M420 460L580 460'), S(tan, 80, 'M450 540L550 540'), S(tan, 50, 'M484 620L516 620'), S(brown, 9, 'M364 420L500 712L636 420ZM400 500L560 440M440 580L600 500M470 640L560 590M600 500L450 440M560 590L400 500'), F(mint, 40, 412, 350, 96, 84), F(pk, 40, 588, 350, 96, 84), F(cream, 42, 500, 230, 112, 100),
        O(dk, 9, 412, 350, 100, 88, 0, .03), O(dk, 9, 588, 350, 100, 88, 0, .03), O(dk, 9, 500, 230, 116, 104, 0, .02), F(rz, 22, 500, 108, 32, 32), S(dk, 8, 'M506 80Q520 40 560 34'), S(rz, 12, 'M440 220L456 206M520 190L538 200M560 250L574 238M470 270L486 280'), S(sun, 12, 'M560 340L576 326M610 380L626 370M380 340L396 352M420 390L436 378')] },
};

const wobble = (n: number) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v) - .5; };

/** One pen, no patience, bad mood. */
function byPip(drawing: Stroke[], [x, y, size]: Face): Stroke[] {
    const lines = drawing.filter(item => item.length > 60 && (!item.ellipse || item.ellipse[2] > 60)).map((item, i) => {
        const base = item.ellipse ? O(id, 12, ...item.ellipse, .06) : item;
        const dx = wobble(i + 1) * 26, dy = wobble(i + 9) * 22;
        const points = base.points.map(([a, b, lifted], k) => [a + dx + Math.sin(k / 7 + i) * 7, b + dy + Math.cos(k / 6 + i) * 6, lifted] as (typeof base.points)[number]);
        return { ...base, points, colour: id, width: 12, path: undefined, ellipse: undefined };
    });
    const at = (a: number, b: number) => `${x + a * size} ${y + b * size}`;
    return [...lines.slice(0, 16),
        S(rz, 17 * size + 3, `M${at(-98, -54)}L${at(-30, -24)}M${at(98, -64)}L${at(34, -26)}`), D(dk, 34 * size, x - 54 * size, y), D(dk, 26 * size, x + 54 * size, y - 4),
        S(dk, 9, `M${at(-66, 64)}Q${at(0, 104)} ${at(72, 56)}`), S(dk, 7, `M${at(-12, 82)}L${at(-12, 116)}L${at(4, 116)}L${at(5, 84)}M${at(5, 116)}L${at(22, 114)}L${at(22, 80)}`)];
}

const cache = new Map<string, TimedStroke[]>();
/** A house drawing as a ghost would have recorded it, finishing a few seconds early. */
export function houseDrawing(slug: string, artist: 'nova' | 'pip'): TimedStroke[] {
    const key = `${slug}:${artist}`;
    let found = cache.get(key);
    if (!found) {
        const entry = NOVA[slug];
        const strokes = !entry ? (artist === 'nova' ? bunnyByNova : bunnyByPip) : artist === 'nova' ? timed(entry.strokes()) : timed(byPip(entry.strokes(), entry.face));
        const length = artist === 'nova' ? 54_000 : 38_000;
        found = strokes.map(item => ({ type: 'brush' as const, colour: item.colour, width: item.width, from: item.from * length, to: item.to * length, points: item.points }));
        cache.set(key, found);
    }
    return found;
}
