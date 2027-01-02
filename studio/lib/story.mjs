// The few words a reel says. One line at a time, and each one has to make sense
// to someone who has never heard of the game.

const SHORT = 14;
const short = (name) => (name.length > SHORT ? `${name.slice(0, SHORT - 1).trimEnd()}…` : name);
const stop = (text) => (text.endsWith('…') ? text : `${text}.`);
const ahead = (left, right) => (left === right ? 'tie' : left > right ? 'left' : 'right');

/** Who the AI and the people picked. null means they said nothing. */
export function picks(capture) {
  const r = capture.result;
  return {
    ai: r.leftScore === null || r.rightScore === null ? null : ahead(r.leftScore, r.rightScore),
    people: r.leftVotes + r.rightVotes === 0 ? null : ahead(r.leftVotes, r.rightVotes),
    winner: r.winner,
  };
}

export function tellStory(capture, names) {
  const { ai, people, winner } = picks(capture);
  const name = { left: short(names.left), right: short(names.right) };
  const r = capture.result;
  const overruled = ai !== null && ai !== 'tie' && winner !== 'tie' && winner !== ai;

  // The question the reel answers. It has to work with the sound off in one second.
  const low = ai === null ? 100 : Math.min(r.leftScore, r.rightScore);
  const gap = ai === null ? 0 : Math.abs(r.leftScore - r.rightScore);
  const hook = overruled ? 'The AI got this one wrong.'
    : gap >= 35 && low > 0 && low < 55 ? `One of these got ${low} out of 100.`
      : 'Which one wins?';

  const aiLine = ai === null ? null : ai === 'tie' ? 'The AI can’t decide.' : stop(`The AI picks ${name[ai]}`);
  const peopleLine = people === null ? null
    : people === 'tie' ? 'People are split.'
      : ai !== null && people === ai ? `People pick ${name[people]} too.`
        : stop(`People pick ${name[people]}`);
  const end = winner === 'tie' ? ['Nobody wins.']
    : overruled ? ['AI overruled.', `${name[winner]} wins!`]
      : people === 'tie' && ai === winner ? ['The AI decides.', `${name[winner]} wins!`]
        : [`${name[winner]} wins!`];
  return { hook, ai: aiLine, people: peopleLine, end };
}

/** A comment short enough to read in passing. Older rounds have whole paragraphs. */
export function shortComment(text, maxWords = 14) {
  if (!text) return '';
  const first = /^.*?[.!?…](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim();
  const words = first.split(/\s+/);
  return words.length <= maxWords ? first : `${words.slice(0, maxWords).join(' ').replace(/[,;:.]$/, '')}…`;
}
