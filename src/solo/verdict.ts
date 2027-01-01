type Side = 'left' | 'right';
interface Verdict { people: Record<Side, number>; ai: Record<Side, number> | null; names: Record<Side, string>; judges?: string }

/** The AI is one vote among the others. It decides when people are split or silent, but never overrules them with a tie. */
export function decide({ people, ai }: Pick<Verdict, 'people' | 'ai'>): Side | null {
    if (people.left !== people.right) return people.left > people.right ? 'left' : 'right';
    return ai && ai.left !== ai.right ? ai.left > ai.right ? 'left' : 'right' : null;
}
export function explain({ people, ai, names, judges = 'People' }: Verdict): string {
    const total = people.left + people.right, ahead: Side = people.left >= people.right ? 'left' : 'right', behind: Side = ahead === 'left' ? 'right' : 'left';
    const voted = total === 1 ? `The only vote went to ${names[ahead]}.` : people.left === people.right ? `${judges} split ${people.left} to ${people.right}.` : `${judges} voted ${people[ahead]} to ${people[behind]} for ${names[ahead]}.`;
    if (!ai) return total ? voted : 'No votes yet.';
    const scores = `${Math.max(ai.left, ai.right)} to ${Math.min(ai.left, ai.right)}`;
    if (ai.left === ai.right) return `${total ? `${voted} ` : ''}The AI scored them level at ${ai.left}.`;
    const pick: Side = ai.left > ai.right ? 'left' : 'right';
    if (!total) return `The AI judge picked ${names[pick]}, ${scores}.`;
    return people.left === people.right ? `${voted} The AI judge settled it for ${names[pick]}, ${scores}.` : `${voted} The AI judge ${pick === ahead ? 'agreed' : `preferred ${names[pick]}, but people have the last word`}.`;
}
