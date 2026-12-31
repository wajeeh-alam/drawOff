/**
 * Every sound in the game, synthesised here so there are no audio files to
 * load or license. Nothing plays before the first click or key press, and one
 * saved switch silences everything.
 */
type Side = 'left' | 'right';
export type Effect = 'tap' | 'join' | 'leave' | 'start' | 'tick' | 'lastTick' | 'pensDown' | 'verdict' | 'win' | 'lose' | 'tie' | 'copy' | 'crumple' | 'undo';

const KEY = 'drawoff-sound';
const SCRATCH_PEAK = .16;
const MUSIC_LEVEL = .2;

let context: AudioContext | null = null;
let master: GainNode, effects: GainNode, music: GainNode;
let noise: AudioBuffer;
let muted = read();
const listeners = new Set<() => void>();

function read() { try { return localStorage.getItem(KEY) === 'off'; } catch { return false; } }

export const isMuted = () => muted;
export function subscribeMuted(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function setMuted(value: boolean) {
    muted = value;
    try { localStorage.setItem(KEY, value ? 'off' : 'on'); } catch { /* the choice lasts for this page only */ }
    if (context) master.gain.setTargetAtTime(value ? 0 : 1, context.currentTime, .03);
    if (!value) unlock();
    listeners.forEach(listener => listener());
}

/** Browsers only allow sound after a gesture, so this runs on the first one. */
function unlock() {
    if (!context) {
        if (typeof AudioContext === 'undefined') return;
        context = new AudioContext();
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -10; limiter.ratio.value = 8; limiter.connect(context.destination);
        master = context.createGain(); master.gain.value = muted ? 0 : 1; master.connect(limiter);
        effects = context.createGain(); effects.connect(master);
        music = context.createGain(); music.gain.value = MUSIC_LEVEL; music.connect(master);
        noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (context.state === 'suspended') void context.resume();
}
if (typeof window !== 'undefined') {
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, unlock, { passive: true, capture: true });
    // Every button and link answers, so no screen has to remember to.
    document.addEventListener('click', event => { if ((event.target as Element | null)?.closest?.('a[href], button:not(:disabled)')) play('tap'); }, { capture: true });
    document.addEventListener('visibilitychange', () => {
        if (!context) return;
        if (document.hidden) void context.suspend(); else void context.resume();
    });
}
const ready = () => context !== null && context.state !== 'closed' && !muted;

interface Note { at?: number; length?: number; level?: number; type?: OscillatorType; to?: number; pan?: number; out?: GainNode }
function tone(frequency: number, { at = 0, length = .18, level = .3, type = 'triangle', to, pan = 0, out = effects }: Note = {}) {
    const now = context!.currentTime + at;
    const source = context!.createOscillator(), gain = context!.createGain(), place = context!.createStereoPanner();
    source.type = type; source.frequency.setValueAtTime(frequency, now);
    if (to) source.frequency.exponentialRampToValueAtTime(to, now + length);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + .006);
    gain.gain.exponentialRampToValueAtTime(.0008, now + length);
    place.pan.value = pan;
    source.connect(gain).connect(place).connect(out);
    source.start(now); source.stop(now + length + .02);
}
function hiss({ at = 0, length = .1, level = .3, frequency = 2400, q = .8, to, pan = 0, out = effects }: { at?: number; length?: number; level?: number; frequency?: number; q?: number; to?: number; pan?: number; out?: GainNode } = {}) {
    const now = context!.currentTime + at;
    const source = context!.createBufferSource(), filter = context!.createBiquadFilter(), gain = context!.createGain(), place = context!.createStereoPanner();
    source.buffer = noise; filter.type = 'bandpass'; filter.frequency.setValueAtTime(frequency, now); filter.Q.value = q;
    if (to) filter.frequency.exponentialRampToValueAtTime(to, now + length);
    gain.gain.setValueAtTime(level, now); gain.gain.exponentialRampToValueAtTime(.0008, now + length);
    place.pan.value = pan;
    source.connect(filter).connect(gain).connect(place).connect(out);
    source.start(now, Math.random() * .5, length + .02);
}

const EFFECTS: Record<Effect, () => void> = {
    tap: () => { tone(520, { length: .07, level: .2 }); hiss({ length: .03, level: .16, frequency: 3200 }); },
    copy: () => { tone(660, { length: .09, level: .18 }); tone(990, { at: .07, length: .14, level: .18 }); },
    join: () => { tone(392, { length: .1, level: .22 }); tone(587, { at: .08, length: .18, level: .22 }); },
    leave: () => { tone(440, { length: .1, level: .16 }); tone(294, { at: .08, length: .2, level: .16 }); },
    undo: () => hiss({ length: .12, level: .16, frequency: 3000, to: 900 }),
    start: () => { [392, 392, 392].forEach((note, i) => tone(note, { at: i * .16, length: .12, level: .24, type: 'square' })); tone(784, { at: .48, length: .5, level: .24, type: 'square' }); hiss({ at: .48, length: .3, level: .2, frequency: 5000 }); },
    tick: () => { hiss({ length: .03, level: .34, frequency: 2100, q: 4 }); tone(1050, { length: .04, level: .1 }); },
    lastTick: () => { hiss({ length: .04, level: .45, frequency: 2600, q: 4 }); tone(1400, { length: .09, level: .22 }); },
    pensDown: () => { [0, .15].forEach(at => { tone(1980, { at, length: .12, level: .13, type: 'square' }); hiss({ at, length: .12, level: .12, frequency: 2200, q: 6 }); }); tone(110, { at: .3, length: .5, level: .5, type: 'sine', to: 55 }); },
    verdict: () => { for (let i = 0; i < 14; i++) hiss({ at: i * .06, length: .05, level: .05 + i * .012, frequency: 260 + i * 12, q: 1.4 }); tone(98, { at: .86, length: .5, level: .5, type: 'sine' }); },
    win: () => { [523, 659, 784, 1047].forEach((note, i) => { tone(note, { at: i * .11, length: .22, level: .24, type: 'square' }); tone(note / 2, { at: i * .11, length: .24, level: .2 }); }); [1047, 1319, 1568].forEach(note => tone(note, { at: .46, length: .9, level: .15 })); hiss({ at: .46, length: .7, level: .16, frequency: 6500 }); },
    lose: () => { [311, 294, 277].forEach((note, i) => tone(note, { at: i * .26, length: .24, level: .2, type: 'sawtooth' })); tone(262, { at: .78, length: .8, level: .2, type: 'sawtooth', to: 233 }); },
    tie: () => { tone(440, { length: .2, level: .22 }); tone(440, { at: .24, length: .2, level: .22 }); tone(466, { at: .48, length: .5, level: .2 }); },
    crumple: () => { for (let i = 0; i < 16; i++) hiss({ at: i * .032 + Math.random() * .02, length: .03 + Math.random() * .04, level: .1 + Math.random() * .2, frequency: 1400 + Math.random() * 3800, q: 1.6 }); },
};

export function play(effect: Effect) { if (ready()) EFFECTS[effect](); }

/** A vote lands like a rubber stamp, on the side it was given to, or in the middle while that is secret. */
export function playVote(side: Side | null) {
    if (!ready()) return;
    const pan = side === null ? 0 : side === 'left' ? -.5 : .5;
    tone(150, { length: .16, level: .6, type: 'sine', to: 62, pan });
    hiss({ length: .06, level: .4, frequency: 900, pan });
    tone(side === 'right' ? 659 : 523, { at: .05, length: .16, level: .16, pan });
}

/* The pencil: one held noise source that gets louder and brighter with speed. */
let pencil: { gain: GainNode; filter: BiquadFilterNode; source: AudioBufferSourceNode } | null = null;
let rest = 0;
export function scratch(distance: number, milliseconds: number, eraser = false) {
    if (!ready()) return;
    if (!pencil) {
        const source = context!.createBufferSource(), filter = context!.createBiquadFilter(), gain = context!.createGain();
        source.buffer = noise; source.loop = true; filter.type = 'bandpass'; filter.Q.value = 1.1; gain.gain.value = 0;
        source.connect(filter).connect(gain).connect(effects); source.start();
        pencil = { gain, filter, source };
    }
    const speed = Math.min(1, distance / Math.max(4, milliseconds) / 2.2), now = context!.currentTime;
    pencil.gain.gain.setTargetAtTime((eraser ? .7 : 1) * SCRATCH_PEAK * speed, now, .02);
    pencil.filter.frequency.setTargetAtTime((eraser ? 700 : 2300) + speed * 2200, now, .03);
    clearTimeout(rest);
    rest = window.setTimeout(stopScratch, 70);
}
export function stopScratch() { if (pencil && context) pencil.gain.gain.setTargetAtTime(0, context.currentTime, .03); }

/*
 * The round's music: a plucked bass, a wooden melody and brushes, made of the
 * same dry sounds as the effects. It is quiet, and it hurries when time runs out.
 */
type Mood = 'waiting' | 'drawing' | 'hurry' | 'voting';
const BEATS: Record<Mood, number> = { waiting: 92, drawing: 116, hurry: 148, voting: 104 };
const BASS = [98, 98, 131, 98, 87.3, 87.3, 110, 87.3];
const TUNE = [392, 0, 494, 587, 0, 494, 440, 0, 392, 0, 330, 392, 0, 440, 494, 0, 349, 0, 440, 523, 0, 440, 392, 0, 349, 392, 440, 0, 494, 0, 587, 0];
let mood: Mood | null = null, step = 0, nextAt = 0, timer = 0;

function schedule() {
    if (!context || !mood) return;
    if (context.state !== 'running') { nextAt = context.currentTime + .1; return; }
    if (nextAt < context.currentTime) nextAt = context.currentTime + .05;
    while (nextAt < context.currentTime + .25) {
        const at = nextAt - context.currentTime, length = 60 / BEATS[mood] / 2, i = step % 32;
        if (i % 4 === 0) tone(BASS[i / 4], { at, length: length * 2.6, level: .55, out: music });
        if (mood !== 'waiting' && i % 4 === 2) tone(BASS[Math.floor(i / 4)] * 2, { at, length, level: .22, out: music });
        const note = mood === 'waiting' && i % 2 ? 0 : TUNE[i];
        if (note) tone(note * (mood === 'hurry' && step % 64 > 31 ? 2 : 1), { at, length: length * 1.5, level: .26, type: 'sine', out: music });
        if (mood !== 'waiting') hiss({ at, length: i % 2 ? .03 : .05, level: i % 4 === 2 ? .22 : .08, frequency: 6800, out: music });
        nextAt += length * (step % 2 ? .88 : 1.12);
        step++;
    }
}
export function playMusic(next: Mood | null) {
    if (next === mood) return;
    if (!mood || !next) step = 0;
    mood = next;
    window.clearInterval(timer);
    if (next) { nextAt = context ? context.currentTime + .08 : 0; timer = window.setInterval(schedule, 60); }
}
