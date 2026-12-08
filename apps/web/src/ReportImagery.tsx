import { useState } from "react";
import { reportImagery, type ImageryReportReason } from "./api";
import "./ReportImagery.css";

const REASONS: Array<{ id: ImageryReportReason; label: string }> = [
  { id: "spoiler", label: "Spoiler text" },
  { id: "blurry", label: "Blurry" },
  { id: "night", label: "Too dark" },
  { id: "broken", label: "Broken / wrong" },
  { id: "other", label: "Other" },
];

type Props = {
  imageId: string;
  lat?: number;
  lng?: number;
  roomCode?: string;
  playerId?: string;
  compact?: boolean;
};

export function ReportImageryControl({
  imageId,
  lat,
  lng,
  roomCode,
  playerId,
  compact = true,
}: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (reason: ImageryReportReason) => {
    if (busy || done) return;
    setBusy(true);
    setError(null);
    try {
      const res = await reportImagery({
        imageId,
        reason,
        lat,
        lng,
        roomCode,
        playerId,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDone(true);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <p className={`report-imagery report-imagery--done${compact ? " report-imagery--compact" : ""}`}>
        Thanks — flagged for review
      </p>
    );
  }

  return (
    <div
      className={`report-imagery${compact ? " report-imagery--compact" : ""}${open ? " report-imagery--open" : ""}`}
    >
      {!open ? (
        <button
          type="button"
          className="report-imagery__trigger"
          onClick={() => setOpen(true)}
        >
          Report imagery
        </button>
      ) : (
        <div className="report-imagery__panel panel" role="dialog" aria-label="Report imagery">
          <header className="report-imagery__header">
            <strong>What’s wrong?</strong>
            <button
              type="button"
              className="ghost"
              onClick={() => setOpen(false)}
              disabled={busy}
            >
              Close
            </button>
          </header>
          <div className="report-imagery__reasons">
            {REASONS.map((r) => (
              <button
                key={r.id}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void submit(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
          {error ? <p className="error">{error}</p> : null}
        </div>
      )}
    </div>
  );
}
