import { nova, novaFace, novaGround, novaSun, paintDrawing, pip, pipFace } from './bunnies';

/**
 * The home page's stage. Two artists drew the same bunny; one edge decides
 * whose half you see, and votes push it. Scrolling plays one round:
 * face, 60 seconds of drawing, votes, winner, and an empty side for the visitor.
 * All positions below are in screens of scroll, from 0 to LENGTH.
 */
type Side = 'left' | 'right';
const LENGTH = 5.8;
const RASPBERRY = '#b5164a', LAVENDER = '#c9c1ff', PAPER = '#f7f7ff', INK = '#1b1840';
const SAMPLE_VOTES: Side[] = ['left', 'right', 'right', 'left'];
const NAMES = { left: 'Nova', right: 'Pip' };
const FAR = 6000;

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const ease = (value: number, from: number, to: number) => { const t = clamp((value - from) / (to - from)); return t * t * (3 - 2 * t); };

export function mountSplitScene(track: HTMLElement, playOpening: boolean) {
    const find = <T extends Element>(selector: string) => track.querySelector<T>(selector)!;
    const stage = find<HTMLElement>('.split-stage');
    const canvas = find<HTMLCanvasElement>('canvas');
    const context = canvas.getContext('2d')!;
    const words = { left: find<HTMLElement>('.split-words-left'), right: find<HTMLElement>('.split-words-right') };
    const cue = find<HTMLElement>('.split-cue');
    const ending = find<HTMLElement>('.split-end');
    const scenes = [...track.querySelectorAll<HTMLElement>('[data-scene]')].map(element => {
        const [from, to] = element.dataset.scene!.split(' ').map(Number);
        return { element, from, to };
    });
    const texts = new Map(['clock', 'left-votes', 'right-votes', 'vote', 'winner'].map(key => [key, [...track.querySelectorAll<HTMLElement>(`[data-text="${key}"]`)]]));
    const write = (key: string, text: string) => texts.get(key)!.forEach(element => { if (element.textContent !== text) element.textContent = text; });
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const listeners = new AbortController();
    const { signal } = listeners;

    let width = 0, height = 0, ratio = 1, screen = 1, stacked = false, dirty = true;
    const measure = () => {
        width = stage.clientWidth; height = stage.clientHeight; ratio = Math.min(2, devicePixelRatio || 1);
        screen = Math.max(1, (track.offsetHeight - height) / LENGTH);
        stacked = width < 761 || width < height * .9;
        canvas.width = width * ratio; canvas.height = height * ratio;
        dirty = true;
    };
    const resize = new ResizeObserver(measure);
    resize.observe(stage); measure();

    const position = () => clamp(scrollY / screen, 0, LENGTH + 1);
    let at = position(), edge = .5, speed = 0, pull = 0, choice: Side | null = null, tugged = !playOpening;
    let last = performance.now(), opened = playOpening && at < .3 ? last : last - 1e5, job = 0;
    const line = { x: 0, y: 0, angle: 0 };

    const inHero = () => at < .8, inVote = () => at > 2.2 && at < 4.1;
    const vote = (side: Side) => {
        const direction = side === 'left' ? 1 : -1;
        if (inHero()) {
            pull = clamp(pull + direction * .13, -.3, .3); speed += direction * .9;
            cue.textContent = Math.abs(pull) < .05 ? 'Dead even' : `${NAMES[pull > 0 ? 'left' : 'right']} is ahead`;
        } else if (inVote()) { choice = side; speed += direction * 1.2; }
        dirty = true;
    };
    let pressed: PointerEvent | null = null;
    stage.addEventListener('pointerdown', event => { pressed = event; }, { signal });
    stage.addEventListener('click', event => {
        if ((event.target as Element).closest('a, button, input, form')) return;
        if (pressed && Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > 12) return;
        const box = stage.getBoundingClientRect();
        vote(event.clientX - box.left < line.x - (event.clientY - box.top - line.y) * Math.tan(line.angle) ? 'left' : 'right');
    }, { signal });

    /** Any input ends the opening at once. */
    const hurry = () => {
        opened = Math.min(opened, performance.now() - 1500);
        for (const animation of document.getAnimations()) if (animation instanceof CSSAnimation && animation.animationName.startsWith('split-open')) animation.updatePlaybackRate(8);
    };
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(type, hurry, { once: true, passive: true, signal });

    /** The four corners of everything on one side of the edge. */
    const area = (side: Side) => {
        const sin = Math.sin(line.angle), cos = Math.cos(line.angle), out = side === 'left' ? -FAR : FAR;
        return [[0, -FAR], [out, -FAR], [out, FAR], [0, FAR]].map(([a, b]) => [line.x + a * cos - b * sin, line.y + a * sin + b * cos]);
    };

    function frame(now: number) {
        job = requestAnimationFrame(frame);
        const step = Math.min(.05, (now - last) / 1000); last = now;
        const target = position();
        if (target > LENGTH + .95) return;
        const before = at;
        at = calm.matches ? target : at + (target - at) * (1 - Math.exp(-step * 11));
        if (Math.abs(target - at) < 1e-4) at = target;
        const opening = calm.matches ? 9 : (now - opened) / 1000;

        const count = { left: 0, right: 0 };
        SAMPLE_VOTES.forEach((side, i) => { if (at > 2.4 + i * .17) count[side]++; });
        if (choice && at > 2.2) count[choice]++;
        const winner = choice ?? 'left'; // the sample AI judge agrees with the visitor
        if (at > 3.65) count[winner]++;
        const total = count.left + count.right, leftWins = winner === 'left';

        /* where the edge wants to be, on a spring */
        const zoomOut = ease(at, .5, .95), finish = ease(at, 5.1, 5.5), heroX = stacked ? .5 : .69;
        let goal = mix(heroX + pull, .5, zoomOut);
        if (at > 2.3) goal = total ? clamp(.5 + (count.left - count.right) / total * .62, .14, .86) : .5;
        goal = mix(mix(goal, leftWins ? 1.35 : -.35, ease(at, 4.05, 4.35)), .5, finish);
        if (!tugged && opening > 1.2) { tugged = true; speed -= 1.5; }
        if (calm.matches) { edge = goal; speed = 0; }
        else { speed += ((goal - edge) * 150 - speed * 15) * step; edge += speed * step; }
        const resting = at === before && Math.abs(speed) < 5e-4 && Math.abs(goal - edge) < 2e-4 && opening > 2;
        if (resting && !dirty) return;
        dirty = false;

        const turn = stacked ? (leftWins ? Math.PI / 2 : -Math.PI / 2) : .085;
        line.angle = mix(.085, turn, finish);
        line.x = stacked ? mix(edge * width, width / 2, finish) : edge * width;
        line.y = mix(height / 2, height * (stacked ? .42 : .5), finish);

        /* the camera: one line, then the face, then the whole drawing */
        const pan = ease(at, .4, .95), near = 1 - ease(opening, 0, 1.35), won = ease(at, 4.05, 4.4);
        const faceScale = stacked ? Math.min(width / 330, height * .64 / 462) : height / 462;
        const wholeScale = Math.min(width * (stacked ? 1.25 : .9) / 1000, height * (stacked ? .55 : .74) / 750);
        const endScale = stacked ? height * .34 / 700 : Math.min(width * .5 / (leftWins ? 760 : 980), height * .86 / 750);
        let scale = mix(faceScale, wholeScale, pan) * (1 + near * near * 7) * (1 + .06 * won);
        let x = mix(heroX * width, width / 2, pan) + (stacked ? 0 : width * .12 * won);
        let y = mix(height * (stacked ? .63 : .54), height * (stacked ? .52 : .57), pan) + height * .02 * won;
        const centreX = finish > 0 && !leftWins ? 505 : 500, centreY = mix(mix(236, 375, pan), 300, near);
        scale = mix(scale, endScale, finish);
        x = mix(x, stacked ? width / 2 : width * (leftWins ? .25 : .765), finish);
        y = mix(y, height * (stacked ? .245 : .5), finish);
        const drawn = at < .5 ? 1 : at < .95 ? 1 - zoomOut : at < 2.15 ? clamp((at - 1) / 1.08) : 1;

        for (const side of ['left', 'right'] as const) {
            const empty = at > 5.05 && side !== winner, corners = area(side);
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.save(); context.beginPath();
            corners.forEach(([a, b]) => context.lineTo(a, b));
            context.clip();
            context.fillStyle = empty ? PAPER : side === 'left' ? RASPBERRY : LAVENDER;
            context.fillRect(0, 0, width, height);
            if (!empty) {
                context.translate(x, y); context.scale(scale, scale);
                context.translate(-centreX, -centreY - (side === 'right' ? 14 * (1 - pan) : 0));
                if (side === 'left' && stacked && finish > 0) {
                    paintDrawing(context, novaGround, 1);
                    context.globalAlpha = 1 - finish;
                    paintDrawing(context, novaSun, 1);
                } else paintDrawing(context, side === 'left' ? (at < .5 ? novaFace : nova) : (at < .5 ? pipFace : pip), drawn);
            }
            context.restore();
            words[side].style.clipPath = `polygon(${corners.map(([a, b]) => `${a.toFixed(1)}px ${b.toFixed(1)}px`).join()})`;
        }
        context.save(); context.translate(line.x, line.y); context.rotate(line.angle); context.fillStyle = PAPER;
        const thickness = 5 + Math.min(14, Math.abs(speed) * 7);
        context.fillRect(-thickness / 2, -FAR, thickness, FAR * 2); context.restore();

        words.left.style.color = !leftWins && at > 4.95 ? INK : '#fff';
        write('left-votes', String(count.left)); write('right-votes', String(count.right));
        write('vote', choice ? `${NAMES[choice]} gets your vote.` : 'Fifteen seconds. Press a side.');
        write('winner', `${NAMES[winner]} takes it.`);
        if (at > .8 && at < 2.4) write('clock', at < 1 ? '60' : String(Math.round(60 * (1 - drawn))).padStart(2, '0'));
        for (const { element, from, to } of scenes) element.classList.toggle('is-on', at >= from && at < to);
        ending.classList.toggle('is-left', !leftWins);
        stage.style.cursor = inHero() || inVote() ? 'pointer' : '';
    }
    job = requestAnimationFrame(frame);

    return { vote, destroy() { cancelAnimationFrame(job); resize.disconnect(); listeners.abort(); } };
}
