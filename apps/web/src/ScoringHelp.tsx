import { MAX_SCORE } from "@map-guesser/shared";
import "./ScoringHelp.css";

type Props = {
  compact?: boolean;
  defaultOpen?: boolean;
};

export function ScoringHelp({ compact = false, defaultOpen = false }: Props) {
  if (compact) {
    return (
      <div className="scoring-help scoring-help--compact">
        <p className="muted">
          Up to <strong>{MAX_SCORE.toLocaleString()} pts</strong> per round.
          Closer pins score more (exponential decay by distance). No pin = 0.
          Easy is more forgiving; Hard decays faster.
        </p>
      </div>
    );
  }

  return (
    <details className="scoring-help" open={defaultOpen}>
      <summary>How scoring works</summary>
      <ul>
        <li>
          Perfect guess: <strong>{MAX_SCORE.toLocaleString()} pts</strong>
        </li>
        <li>Score falls off exponentially as distance grows</li>
        <li>Scoring uses the world distance scale for every game</li>
        <li>
          <strong>Easy</strong> softens the curve; <strong>Hard</strong> is
          steeper
        </li>
        <li>Skipped / no pin = 0 for that round</li>
      </ul>
    </details>
  );
}
