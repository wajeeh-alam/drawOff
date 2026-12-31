/** Counts up to a score as the reveal runs. */
export const ScoreCount = ({ value, at }: { value: number; at: number }) => <strong>{Math.round(value * Math.min(1, at))}</strong>;
