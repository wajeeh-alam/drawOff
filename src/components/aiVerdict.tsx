import type { Marks } from '../solo/words';
import { ScoreCount } from './scoreCount';

interface Props { score: number; /** How far the reveal has counted, 0 to 1. */ at: number; over: boolean; comment: string | null | undefined; marks: Marks | null | undefined }

/** The AI judge on one drawing: the score, its one-liner, and the three marks the score is made of. */
export function AiVerdict({ score, at, over, comment, marks }: Props) {
    return <>
        <p><ScoreCount value={score} at={at} /><span>AI score</span></p>
        <div className="verdict-words">
            {over && comment && <p>{comment}</p>}
            {over && marks && <dl className="marks">{(['likeness', 'craft', 'spark'] as const).map(name => <div key={name}><dt>{name}</dt><dd>{marks[name]}</dd></div>)}</dl>}
        </div>
    </>;
}
