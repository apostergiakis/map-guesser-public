import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  confirmAccount,
  fetchMe,
  loginAccount,
  registerAccount,
  resendConfirmationCode,
} from "./api";
import { ensureAmplify } from "./amplifyClient";
import { usesAmplifyBackend } from "./backendMode";
import "./Home.css";

type Mode = "login" | "register";

type Props = {
  mode: Mode;
  onAuthed: (user: { id: string; email: string; nickname: string }) => void;
};

export function AuthPage({ mode, onAuthed }: Props) {
  const navigate = useNavigate();
  const onAuthedRef = useRef(onAuthed);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [nickname, setNickname] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const amplify = usesAmplifyBackend();

  useEffect(() => {
    onAuthedRef.current = onAuthed;
  }, [onAuthed]);

  useEffect(() => {
    if (!amplify) return;
    let active = true;

    void (async () => {
      try {
        await ensureAmplify();
        const me = await fetchMe();
        if (me && active) {
          onAuthedRef.current(me);
          navigate("/", { replace: true });
        }
      } catch {
        /* Amplify not configured yet */
      }
    })();

    return () => {
      active = false;
    };
  }, [amplify, navigate]);

  const enterConfirm = (message?: string) => {
    setNeedsConfirm(true);
    setError(null);
    setInfo(
      message ??
        "Enter the confirmation code from your email. Resend if it expired.",
    );
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    if (needsConfirm) {
      const conf = await confirmAccount({ email, code: confirmCode.trim() });
      if (!conf.ok) {
        setBusy(false);
        setError(conf.error);
        return;
      }
      if (password.length < 8) {
        setBusy(false);
        setNeedsConfirm(false);
        setInfo("Email confirmed — log in with your password.");
        return;
      }
      const login = await loginAccount({ email, password });
      setBusy(false);
      if (!login.ok) {
        setNeedsConfirm(false);
        setError(login.error);
        return;
      }
      onAuthed(login.user);
      navigate("/", { replace: true });
      return;
    }

    const res =
      mode === "login"
        ? await loginAccount({ email, password })
        : await registerAccount({ email, password, nickname });
    setBusy(false);
    if (!res.ok) {
      if ("needsConfirmation" in res && res.needsConfirmation) {
        enterConfirm(res.error);
        return;
      }
      setError(res.error);
      return;
    }
    if ("needsConfirmation" in res && res.needsConfirmation) {
      enterConfirm(
        mode === "register"
          ? "We sent a code to your email (or resent it if you already started)."
          : undefined,
      );
      return;
    }
    onAuthed(res.user);
    navigate("/", { replace: true });
  };

  const resend = async () => {
    if (!email.trim()) {
      setError("Enter your email first.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await resendConfirmationCode(email.trim());
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setInfo("New code sent — check your inbox (and spam).");
  };

  return (
    <div className="home">
      <div className="home__stage" aria-hidden>
        <div className="home__aurora home__aurora--a" />
        <div className="home__aurora home__aurora--b" />
        <div className="home__contours" />
        <div className="home__grid" />
      </div>
      <div className="home__layout">
        <header className="home__brand">
          <p className="home__eyebrow">
            <span className="home__eyebrow-dot" />
            Account
          </p>
          <h1>Map Guesser</h1>
          <p className="home__lede">
            {needsConfirm
              ? "Paste the email code, keep your password handy, then confirm."
              : mode === "login"
                ? "Log in for Ranked and the leaderboard. Guests can still play party."
                : "Create an account for Ranked. Party play stays guest-friendly."}
          </p>
        </header>
        <div className="home__form-shell">
          <div className="home__bezel">
            <section className="home__card panel">
            <h2>
              {needsConfirm
                ? "Confirm email"
                : mode === "login"
                  ? "Log in"
                  : "Create account"}
            </h2>

            {mode === "register" && !needsConfirm && (
              <label className="field">
                <span>Nickname</span>
                <input
                  value={nickname}
                  maxLength={20}
                  onChange={(e) => setNickname(e.target.value)}
                />
              </label>
            )}
            <label className="field">
              <span>Email</span>
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Password</span>
              <input
                type="password"
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {needsConfirm && (
              <label className="field">
                <span>Confirmation code</span>
                <input
                  value={confirmCode}
                  onChange={(e) => setConfirmCode(e.target.value)}
                  autoComplete="one-time-code"
                  autoFocus
                />
              </label>
            )}
            {info && <p className="muted">{info}</p>}
            {error && <p className="error">{error}</p>}
            <div className="home__actions">
              <button
                disabled={
                  busy ||
                  !email.trim() ||
                  (needsConfirm
                    ? confirmCode.trim().length < 4
                    : password.length < 8 ||
                      (mode === "register" && !nickname.trim()))
                }
                onClick={() => void submit()}
              >
                {busy
                  ? "…"
                  : needsConfirm
                    ? "Confirm"
                    : mode === "login"
                      ? "Log in"
                      : "Register"}
              </button>
              <Link className="button-link" to="/">
                Back home
              </Link>
            </div>
            {needsConfirm ? (
              <p className="muted">
                <button
                  type="button"
                  className="linkish"
                  disabled={busy || !email.trim()}
                  onClick={() => void resend()}
                >
                  Resend code
                </button>
                {" · "}
                <button
                  type="button"
                  className="linkish"
                  disabled={busy}
                  onClick={() => {
                    setNeedsConfirm(false);
                    setConfirmCode("");
                    setInfo(null);
                    setError(null);
                  }}
                >
                  Back
                </button>
              </p>
            ) : (
              <p className="muted">
                {mode === "login" ? (
                  <>
                    No account? <Link to="/register">Register</Link>
                  </>
                ) : (
                  <>
                    Have an account? <Link to="/login">Log in</Link>
                  </>
                )}
                {amplify ? (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className="linkish"
                      disabled={busy}
                      onClick={() =>
                        enterConfirm(
                          "Already registered but never confirmed? Enter email, password, and the code.",
                        )
                      }
                    >
                      I have a code
                    </button>
                  </>
                ) : (
                  <> · Local Express auth when not on Amplify.</>
                )}
              </p>
            )}
          </section>
          </div>
        </div>
      </div>
    </div>
  );
}
