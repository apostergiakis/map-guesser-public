import { Link } from "react-router-dom";
import { isAdminEmail } from "./admin";
import "./Home.css";

type Props = {
  nickname: string;
  onNickname: (v: string) => void;
  nicknameLocked?: boolean;
  joinCode: string;
  onJoinCode: (v: string) => void;
  error: string | null;
  hasMapillary?: boolean;
  signedIn?: boolean;
  userEmail?: string | null;
  userNickname?: string | null;
  personalBest?: number | null;
  onSolo: () => void;
  onCreate: () => void;
  onRankedSolo: () => void;
  onRankedCreate: () => void;
  onDaily: () => void;
  onJoin: () => void;
  dailyDayKey?: string;
  onLogout?: () => void;
  recentMatches?: Array<{
    id: string;
    roomCode: string;
    totalScore: number;
    placed: number;
    playerCount: number;
    totalRounds?: number | null;
    ranked?: boolean;
    daily?: boolean;
    playedAt: number;
  }>;
};

function CompassMark() {
  return (
    <svg
      className="home__compass"
      viewBox="0 0 420 420"
      aria-hidden
    >
      <defs>
        <radialGradient id="compGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#2a6791" stopOpacity="0.28" />
          <stop offset="55%" stopColor="#2f6f9a" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#2f6f9a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="210" cy="210" r="200" fill="url(#compGlow)" />
      <circle
        cx="210"
        cy="210"
        r="168"
        fill="none"
        stroke="rgba(21,32,41,0.12)"
        strokeWidth="1"
        strokeDasharray="3 7"
      />
      <circle
        cx="210"
        cy="210"
        r="132"
        fill="none"
        stroke="rgba(10,138,126,0.35)"
        strokeWidth="1.5"
      />
      <circle
        cx="210"
        cy="210"
        r="88"
        fill="rgba(255,255,255,0.35)"
        stroke="rgba(21,32,41,0.14)"
        strokeWidth="1"
      />
      <g className="home__compass-needle">
        <path d="M210 58 L232 210 L210 196 L188 210 Z" fill="#2a6791" />
        <path d="M210 362 L188 210 L210 224 L232 210 Z" fill="#152029" />
      </g>
      <circle cx="210" cy="210" r="10" fill="#152029" />
      <circle cx="210" cy="210" r="4.5" fill="#e7eef3" />
      <text
        x="210"
        y="42"
        textAnchor="middle"
        fill="#1f4f72"
        fontSize="18"
        fontFamily="var(--font-body), system-ui"
        fontWeight="700"
        letterSpacing="0.2em"
      >
        N
      </text>
    </svg>
  );
}

export function Home({
  nickname,
  onNickname,
  nicknameLocked = false,
  joinCode,
  onJoinCode,
  error,
  hasMapillary = true,
  signedIn = false,
  userEmail = null,
  userNickname = null,
  personalBest = null,
  recentMatches = [],
  onSolo,
  onCreate,
  onRankedSolo,
  onRankedCreate,
  onDaily,
  onJoin,
  onLogout,
  dailyDayKey,
}: Props) {
  const canPlay = nickname.trim().length > 0;
  const displayName = userNickname?.trim() || nickname.trim() || "cartographer";
  const dayLabel = dailyDayKey ?? "today";
  const isAdmin = isAdminEmail(userEmail);

  return (
    <div className="home">
      <div className="home__stage" aria-hidden>
        <div className="home__aurora home__aurora--a" />
        <div className="home__aurora home__aurora--b" />
        <div className="home__contours" />
        <div className="home__grid" />
        <CompassMark />
      </div>

      <div className="home__layout">
        <header className="home__brand">
          <h1>
            Map
            <span className="home__title-break">Guesser</span>
          </h1>
          <p className="home__lede">
            Drop into living streets. Plant a pin. Score the distance — party with
            friends or climb the ranked ladder.
          </p>
          {!hasMapillary && (
            <p className="home__banner error" role="status">
              Street imagery is offline — set{" "}
              <code>MAPILLARY_ACCESS_TOKEN</code> or{" "}
              <code>MAPILLARY_ACCESS_TOKENS</code> on the server (
              <a
                href="https://www.mapillary.com/dashboard/developers"
                target="_blank"
                rel="noreferrer"
              >
                free developer token
              </a>
              ).
            </p>
          )}
          <p className="home__account muted">
            {signedIn ? (
              <>
                <strong>{displayName}</strong>
                {personalBest != null ? (
                  <> · best {personalBest.toLocaleString()} pts</>
                ) : null}
                {" · "}
                <Link to="/leaderboard">Leaderboard</Link>
                {" · "}
                <Link to="/history">History</Link>
                {isAdmin ? (
                  <>
                    {" · "}
                    <Link to="/pool-health">Pool</Link>
                  </>
                ) : null}
                {onLogout ? (
                  <>
                    {" · "}
                    <button type="button" className="linkish" onClick={onLogout}>
                      Log out
                    </button>
                  </>
                ) : null}
                {userEmail ? (
                  <span className="home__account-email"> · {userEmail}</span>
                ) : null}
              </>
            ) : (
              <>
                Guest party is open.{" "}
                <Link to="/login">Log in</Link> for Ranked ·{" "}
                <Link to="/leaderboard">Leaderboard</Link>
              </>
            )}
          </p>
        </header>

        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel">
              <label className="field">
                <span>Nickname</span>
                <input
                  value={nickname}
                  maxLength={20}
                  placeholder="Captain Cartographer"
                  disabled={nicknameLocked}
                  onChange={(e) => onNickname(e.target.value)}
                />
              </label>

              <div className="home__modes">
                <article className="home__mode home__mode--party">
                  <div className="home__mode-rail" aria-hidden />
                  <header>
                    <p className="home__mode-kicker">Casual</p>
                    <h2>Party</h2>
                    <p>Custom rules. Guests welcome. Share a room link.</p>
                  </header>
                  <div className="home__actions">
                    <button disabled={!canPlay} onClick={onSolo}>
                      Play solo
                    </button>
                    <button
                      className="secondary"
                      disabled={!canPlay}
                      onClick={onCreate}
                    >
                      Create room
                    </button>
                  </div>
                </article>

                <article className="home__mode home__mode--ranked">
                  <div className="home__mode-rail" aria-hidden />
                  <header>
                    <p className="home__mode-kicker">Competitive</p>
                    <h2>Ranked</h2>
                    <p>One best run on the ladder. Account required.</p>
                    <p className="home__locked-chip" aria-label="Locked rules">
                      <span>5</span>
                      <span>60s</span>
                      <span>World</span>
                      <span>Normal</span>
                      <span>Classic</span>
                    </p>
                  </header>
                  <div className="home__actions">
                    <button
                      disabled={!canPlay || !signedIn}
                      onClick={onRankedSolo}
                      title={signedIn ? undefined : "Sign in to play ranked"}
                    >
                      Ranked solo
                    </button>
                    <button
                      className="secondary"
                      disabled={!canPlay || !signedIn}
                      onClick={onRankedCreate}
                      title={signedIn ? undefined : "Sign in to play ranked"}
                    >
                      Ranked room
                    </button>
                  </div>
                  {!signedIn && (
                    <p className="home__mode-hint muted">
                      <Link to="/login">Log in</Link> or{" "}
                      <Link to="/register">register</Link> to unlock.
                    </p>
                  )}
                </article>

                <article className="home__mode home__mode--daily">
                  <div className="home__mode-rail" aria-hidden />
                  <header>
                    <p className="home__mode-kicker">Shared day</p>
                    <h2>Daily</h2>
                    <p>
                      One challenge for {dayLabel} (UTC). Same five spots for
                      everyone.
                    </p>
                    <p className="home__locked-chip" aria-label="Locked rules">
                      <span>5</span>
                      <span>60s</span>
                      <span>World</span>
                      <span>Normal</span>
                      <span>Classic</span>
                    </p>
                  </header>
                  <div className="home__actions">
                    <button
                      disabled={!canPlay || !signedIn}
                      onClick={onDaily}
                      title={
                        signedIn ? undefined : "Sign in to play Daily Challenge"
                      }
                    >
                      Play daily
                    </button>
                    <Link className="button-link secondary" to="/daily">
                      Day board
                    </Link>
                  </div>
                  {!signedIn && (
                    <p className="home__mode-hint muted">
                      <Link to="/login">Sign in</Link> required to start.
                    </p>
                  )}
                </article>
              </div>

              <div className="home__join">
                <label className="field">
                  <span>Join with code</span>
                  <input
                    value={joinCode}
                    maxLength={6}
                    placeholder="ABC123"
                    onChange={(e) => onJoinCode(e.target.value.toUpperCase())}
                  />
                </label>
                <button
                  className="secondary"
                  disabled={!canPlay || joinCode.trim().length < 4}
                  onClick={onJoin}
                >
                  Join
                </button>
              </div>

              {signedIn && recentMatches.length > 0 ? (
                <section className="home__recent" aria-label="Recent runs">
                  <h2 className="home__recent-title">Recent runs</h2>
                  <ul className="home__recent-list">
                    {recentMatches.slice(0, 5).map((m) => (
                      <li key={m.id}>
                        <span>
                          {m.daily
                            ? "Daily"
                            : m.ranked
                              ? "Ranked"
                              : "Party"}{" "}
                          #{m.placed}/
                          {m.playerCount}
                          {m.totalRounds != null
                            ? ` · ${m.totalRounds}r`
                            : ""}
                          <span className="muted"> · {m.roomCode}</span>
                        </span>
                        <strong>{m.totalScore.toLocaleString()} pts</strong>
                      </li>
                    ))}
                  </ul>
                  <Link className="linkish" to="/history">
                    Full history
                  </Link>
                </section>
              ) : null}

              {error && <p className="error">{error}</p>}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
