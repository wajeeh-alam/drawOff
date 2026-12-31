const KEY = 'drawoff-display-name';
const HOW = ['Wobbly', 'Speedy', 'Sleepy', 'Bold', 'Inky', 'Sneaky', 'Jolly', 'Grumpy', 'Lucky', 'Fuzzy', 'Clever', 'Rowdy', 'Tiny', 'Mighty', 'Curly', 'Zesty'];
const WHO = ['Fox', 'Otter', 'Badger', 'Heron', 'Moose', 'Gecko', 'Lynx', 'Puffin', 'Walrus', 'Magpie', 'Ferret', 'Toad', 'Bison', 'Newt', 'Yak', 'Crab'];
const pick = (list: string[]) => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];

export const cleanName = (value: string) => value.trim().replace(/\s+/g, ' ');
export const isValidName = (value: string) => value.length >= 2 && value.length <= 24;
export function savedName() { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } }
export function saveName(name: string) { try { localStorage.setItem(KEY, name); } catch { /* it lasts for this page */ } }

let made = '';
/** Nobody is ever nameless: a drawing needs a signature other people can read. */
export function signature(): { name: string; made: boolean } {
    const saved = savedName();
    if (saved && saved !== made) return { name: saved, made: false };
    made ||= `${pick(HOW)} ${pick(WHO)}`;
    saveName(made);
    return { name: made, made: true };
}
