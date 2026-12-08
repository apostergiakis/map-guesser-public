import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router-dom";
import type {
  DifficultyId,
  LatLng,
  MovementMode,
  RoomPublic,
  TeamId,
  TimerSeconds,
} from "@map-guesser/shared";
import { utcDayKey } from "@map-guesser/shared";
import {
  continueReveal,
  createRoom,
  fetchMe,
  fetchLeaderboard,
  fetchMatchHistory,
  joinRoom,
  leaveRoom,
  logoutAccount,
  markViewReady,
  onRoomState,
  onSocketConnect,
  recordDailyScore,
  recordMatch,
  recordRankedScore,
  rejoinRoom,
  rematch,
  setReady,
  setTeam,
  startGame,
  submitGuess,
  syncRoom,
  updateSettings,
  type Ack,
  type AuthUser,
  type LeaderboardRow,
} from "./api";
import { usesAmplifyBackend } from "./backendMode";
import { isAdminEmail } from "./admin";
import { AuthPage } from "./Auth";
import { DailyPage } from "./Daily";
import { GameView } from "./Game";
import { Home } from "./Home";
import { HistoryPage } from "./History";
import { LeaderboardPage } from "./Leaderboard";
import { Lobby } from "./Lobby";
import { PoolHealthPage } from "./PoolHealth";
import {
  getLastRoom,
  getNickname,
  getPlayerId,
  setLastRoom,
  setNickname as persistNickname,
  setPlayerId,
  resetGuestPlayerId,
} from "./session";
import { busyBootCopy } from "./backendMode";
import { useConfig } from "./useConfig";
import { useViewerToken } from "./useViewerToken";

function BootScreen({
  label = "Warming up Map Guesser…",
  detail,
}: {
  label?: string;
  detail?: string;
}) {
  return (
    <div className="boot-screen" role="status" aria-live="polite">
      <div className="boot-screen__card panel">
        <div className="load-mark" aria-hidden>
          <span className="load-mark__ring" />
          <span className="load-mark__ring load-mark__ring--delay" />
          <span className="load-mark__needle" />
        </div>
        <p className="boot-screen__label">{label}</p>
        {detail ? <p className="boot-screen__detail muted">{detail}</p> : null}
        <div className="load-bar" aria-hidden>
          <span className="load-bar__fill" />
        </div>
      </div>
    </div>
  );
}

type Session = {
  playerId: string;
  user: AuthUser | null;
  /** False until the initial `/api/auth/me` (or Amplify) check finishes. */
  authReady: boolean;
  applyAuth: (user: AuthUser) => void;
  logout: () => Promise<void>;
  config: { hasMapillary: boolean } | null;
  configError: string | null;
  nickname: string;
  handleNickname: (v: string) => void;
  joinCode: string;
  setJoinCode: (v: string) => void;
  room: RoomPublic | null;
  error: string | null;
  busy: boolean;
  busyKind: "room" | "join" | "start" | "generic" | null;
  mapillaryToken: string;
  tokenError: string | null;
  refreshViewerToken: () => void;
  onSolo: () => Promise<void>;
  onCreate: () => Promise<void>;
  onRankedSolo: () => Promise<void>;
  onRankedCreate: () => Promise<void>;
  onDaily: () => Promise<void>;
  onJoin: (code?: string) => Promise<void>;
  onLeave: () => void;
  onSettings: (patch: {
    mapPreset?: RoomPublic["settings"]["mapPreset"];
    timerSeconds?: TimerSeconds;
    teamsEnabled?: boolean;
    teamCount?: number;
    totalRounds?: number;
    movement?: MovementMode;
    difficulty?: DifficultyId;
  }) => Promise<void>;
  onReady: (ready: boolean) => Promise<void>;
  onTeam: (teamId: Exclude<TeamId, null>) => Promise<void>;
  onStart: () => Promise<void>;
  onGuess: (guess: LatLng | null) => Promise<void>;
  onViewReady: () => Promise<void>;
  onContinue: () => Promise<void>;
  onRematch: () => Promise<void>;
  rematchLobby: boolean;
  tryEnterCode: (code: string) => Promise<boolean>;
  recordFinishedMatch: () => Promise<void>;
  rankedPb: { improved: boolean; bestScore: number } | null;
  dailyResult: {
    improved: boolean;
    bestScore: number;
    place?: number;
    total?: number;
    dayKey?: string;
  } | null;
  personalBest: number | null;
};

const SessionCtx = createContext<Session | null>(null);

function useSession(): Session {
  const ctx = useContext(SessionCtx);
  if (!ctx) throw new Error("Session missing");
  return ctx;
}

function SessionProvider({ children }: { children: ReactNode }) {
  const [playerId, setPlayerIdState] = useState(getPlayerId);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const { config, error: configError } = useConfig();
  const navigate = useNavigate();
  const [nickname, setNickname] = useState(getNickname);
  const [joinCode, setJoinCode] = useState(getLastRoom);
  const [room, setRoom] = useState<RoomPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyKind, setBusyKind] = useState<
    "room" | "join" | "start" | "generic" | null
  >(null);
  const [rankedPb, setRankedPb] = useState<{
    improved: boolean;
    bestScore: number;
  } | null>(null);
  const [dailyResult, setDailyResult] = useState<{
    improved: boolean;
    bestScore: number;
    place?: number;
    total?: number;
    dayKey?: string;
  } | null>(null);
  const [personalBest, setPersonalBest] = useState<number | null>(null);
  const [rematchLobby, setRematchLobby] = useState(false);
  const busyRef = useRef(false);
  const roomRef = useRef<RoomPublic | null>(null);
  const nicknameRef = useRef(nickname);
  const recordedMatchRef = useRef<string | null>(null);

  const refreshPersonalBest = useCallback(async (userId: string) => {
    try {
      const rows = await fetchLeaderboard(200);
      const mine = rows.find((r: LeaderboardRow) => r.userId === userId);
      setPersonalBest(mine ? mine.bestScore : null);
    } catch {
      setPersonalBest(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchMe()
      .then((me) => {
        if (cancelled) return;
        if (me) {
          setUser(me);
          setPlayerId(me.id);
          setPlayerIdState(me.id);
          setNickname(me.nickname);
          persistNickname(me.nickname);
          void refreshPersonalBest(me.id);
        }
      })
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshPersonalBest]);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    nicknameRef.current = nickname;
  }, [nickname]);

  useEffect(() => {
    if (room?.phase === "final" && user && room.players.some((p) => p.id === user.id)) {
      if (recordedMatchRef.current === room.code) return;
      recordedMatchRef.current = room.code;
      void recordMatch(room.code);
      if (room.ranked) {
        void recordRankedScore(room.code).then((res: {
          ok: boolean;
          bestScore?: number;
          improved?: boolean;
          error?: string;
        }) => {
          if (res.ok && res.bestScore != null) {
            setRankedPb({
              improved: Boolean(res.improved),
              bestScore: res.bestScore,
            });
            setPersonalBest(res.bestScore);
          }
        });
      }
      if (room.daily) {
        void recordDailyScore(room.code).then(
          (res: {
            ok: boolean;
            bestScore?: number;
            improved?: boolean;
            place?: number;
            total?: number;
            dayKey?: string;
            error?: string;
          }) => {
            if (res.ok && res.bestScore != null) {
              setDailyResult({
                improved: Boolean(res.improved),
                bestScore: res.bestScore,
                place: res.place,
                total: res.total,
                dayKey: res.dayKey ?? room.dayKey ?? undefined,
              });
            }
          },
        );
      }
    }
    if (room?.phase !== "final") {
      recordedMatchRef.current = null;
    }
  }, [
    room?.phase,
    room?.code,
    room?.ranked,
    room?.daily,
    room?.dayKey,
    room?.players,
    user,
  ]);

  const inRoom = Boolean(room?.code);
  const {
    token: mapillaryToken,
    error: tokenError,
    refresh: refreshViewerToken,
  } = useViewerToken(playerId, room?.code ?? null, inRoom);

  useEffect(() => {
    if (!room?.code) return;
    return onRoomState(room.code, setRoom, playerId);
  }, [room?.code, playerId]);

  // Nudge server when any deadline passes (round / load / reveal AFK).
  useEffect(() => {
    if (!usesAmplifyBackend()) return;
    const deadline = room?.nextDeadlineAt ?? room?.round?.endsAt ?? null;
    if (!room?.code || deadline == null) return;
    const delay = Math.max(0, deadline - Date.now()) + 250;
    const t = window.setTimeout(() => {
      void syncRoom(playerId, room.code).then((res) => {
        if (res.ok && res.room) setRoom(res.room);
      });
    }, delay);
    return () => window.clearTimeout(t);
  }, [
    room?.code,
    room?.nextDeadlineAt,
    room?.round?.endsAt,
    room?.phase,
    playerId,
  ]);

  useEffect(() => {
    return onSocketConnect(() => {
      const current = roomRef.current;
      if (!current) return;
      void rejoinRoom({
        code: current.code,
        playerId,
        nickname: nicknameRef.current,
      }).then((res) => {
        if (res.ok && res.room) setRoom(res.room);
      });
    });
  }, [playerId]);

  const handleNickname = (value: string) => {
    setNickname(value);
    persistNickname(value);
  };

  const applyAuth = (next: AuthUser) => {
    setUser(next);
    setAuthReady(true);
    setPlayerId(next.id);
    setPlayerIdState(next.id);
    setNickname(next.nickname);
    persistNickname(next.nickname);
    void refreshPersonalBest(next.id);
  };

  const logout = async () => {
    await logoutAccount();
    setUser(null);
    setAuthReady(true);
    setPersonalBest(null);
    setRankedPb(null);
    const guest = resetGuestPlayerId();
    setPlayerIdState(guest);
  };

  const withAck = useCallback(async <T = unknown,>(
    fn: () => Promise<Ack<T>>,
    kind: "room" | "join" | "start" | "generic" = "generic",
  ): Promise<Ack<T>> => {
    if (busyRef.current) {
      return { ok: false as const, error: "Please wait…" };
    }
    busyRef.current = true;
    setBusy(true);
    setBusyKind(kind);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok && res.error !== "Please wait…") setError(res.error);
      return res;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      return { ok: false as const, error: message };
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyKind(null);
    }
  }, []);

  const enterRoom = useCallback(
    (next: RoomPublic) => {
      setRoom(next);
      setLastRoom(next.code);
      navigate(`/r/${next.code}`, { replace: true });
    },
    [navigate],
  );

  const onSolo = async () => {
    const res = await withAck(
      () => createRoom({ playerId, nickname, solo: true }),
      "room",
    );
    if (res.ok && res.room) enterRoom(res.room);
  };

  const onCreate = async () => {
    const res = await withAck(
      () => createRoom({ playerId, nickname }),
      "room",
    );
    if (res.ok && res.room) enterRoom(res.room);
  };

  const onRankedSolo = async () => {
    if (!user) {
      setError("Sign in to play ranked");
      return;
    }
    const res = await withAck(
      () =>
        createRoom({
          playerId: user.id,
          nickname,
          solo: true,
          ranked: true,
        }),
      "room",
    );
    if (res.ok && res.room) enterRoom(res.room);
  };

  const onRankedCreate = async () => {
    if (!user) {
      setError("Sign in to play ranked");
      return;
    }
    const res = await withAck(
      () =>
        createRoom({
          playerId: user.id,
          nickname,
          ranked: true,
        }),
      "room",
    );
    if (res.ok && res.room) enterRoom(res.room);
  };

  const onDaily = async () => {
    if (!user) {
      setError("Sign in to play the Daily Challenge");
      return;
    }
    setDailyResult(null);
    const res = await withAck(
      () =>
        createRoom({
          playerId: user.id,
          nickname,
          solo: true,
          daily: true,
          dayKey: utcDayKey(),
        }),
      "room",
    );
    if (res.ok && res.room) enterRoom(res.room);
  };

  const tryEnterCode = async (code: string): Promise<boolean> => {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return false;
    const nick = nickname.trim() || getNickname();
    const rejoin = await withAck(
      () => rejoinRoom({ code: trimmed, playerId, nickname: nick }),
      "join",
    );
    if (rejoin.ok && rejoin.room) {
      enterRoom(rejoin.room);
      return true;
    }
    const res = await withAck(
      () =>
        joinRoom({
          code: trimmed,
          playerId: user?.id ?? playerId,
          nickname: nick,
          ranked: Boolean(user),
        }),
      "join",
    );
    if (!res.ok) {
      // Ranked rooms reject guest apiKey joins — retry with Cognito if signed in.
      if (
        user &&
        !res.ok &&
        /sign in to join a ranked/i.test(res.error)
      ) {
        const ranked = await withAck(
          () =>
            joinRoom({
              code: trimmed,
              playerId: user.id,
              nickname: nick,
              ranked: true,
            }),
          "join",
        );
        if (ranked.ok && ranked.room) {
          enterRoom(ranked.room);
          return true;
        }
      }
      return false;
    }
    enterRoom(res.room!);
    return true;
  };

  const onJoin = async (code = joinCode) => {
    await tryEnterCode(code);
  };

  const onLeave = () => {
    if (roomRef.current?.phase === "starting") return;
    busyRef.current = false;
    setBusy(false);
    setBusyKind(null);
    const code = roomRef.current?.code;
    if (code) void leaveRoom(playerId, code);
    setRoom(null);
    setRankedPb(null);
    setRematchLobby(false);
    setError(null);
    navigate("/", { replace: true });
  };

  const onSettings = async (patch: {
    mapPreset?: RoomPublic["settings"]["mapPreset"];
    timerSeconds?: TimerSeconds;
    teamsEnabled?: boolean;
    teamCount?: number;
    totalRounds?: number;
    movement?: MovementMode;
    difficulty?: DifficultyId;
  }) => {
    const code = roomRef.current?.code;
    if (!code) return;
    const previous = roomRef.current;
    // Optimistic — Amplify has no socket fanout; controlled inputs snap back otherwise.
    setRoom((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, ...patch } } : prev,
    );
    const res = await withAck(() => updateSettings(playerId, code, patch));
    if (res.ok && res.room) setRoom(res.room);
    else if (!res.ok && previous) setRoom(previous);
  };

  const onReady = async (ready: boolean) => {
    const code = roomRef.current?.code;
    if (!code) return;
    const previous = roomRef.current;
    setRoom((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        players: prev.players.map((p) =>
          p.id === playerId ? { ...p, ready } : p,
        ),
      };
    });
    const res = await withAck(() => setReady(playerId, code, ready));
    if (res.ok && res.room) setRoom(res.room);
    else if (!res.ok && previous) setRoom(previous);
  };

  const onTeam = async (teamId: Exclude<TeamId, null>) => {
    const code = roomRef.current?.code;
    if (!code) return;
    const previous = roomRef.current;
    setRoom((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        players: prev.players.map((p) =>
          p.id === playerId ? { ...p, teamId } : p,
        ),
      };
    });
    const res = await withAck(() => setTeam(playerId, code, teamId));
    if (res.ok && res.room) setRoom(res.room);
    else if (!res.ok && previous) setRoom(previous);
  };

  const onStart = async () => {
    const code = roomRef.current?.code;
    if (!code) return;
    const res = await withAck(() => startGame(playerId, code), "start");
    if (res.ok && res.room) {
      setRematchLobby(false);
      setRoom(res.room);
    }
  };

  const onGuess = async (guess: LatLng | null) => {
    const code = roomRef.current?.code;
    if (!code) return;
    const res = await withAck(() => submitGuess(playerId, code, guess));
    if (res.ok && res.room) setRoom(res.room);
  };

  const onViewReady = async () => {
    const code = roomRef.current?.code;
    if (!code) return;
    // Don't use withAck — must not be blocked by game:start / other busy work.
    const res = await markViewReady(playerId, code);
    if (res.ok && res.room) setRoom(res.room);
    if (!res.ok && res.error !== "Please wait…") setError(res.error);
  };

  const onContinue = async () => {
    const code = roomRef.current?.code;
    if (!code) return;
    const res = await withAck(() => continueReveal(playerId, code));
    if (res.ok && res.room) setRoom(res.room);
  };

  const onRematch = async () => {
    const code = roomRef.current?.code;
    if (!code) return;
    setRankedPb(null);
    const res = await withAck(() => rematch(playerId, code));
    if (res.ok && res.room) {
      setRematchLobby(true);
      setRoom(res.room);
    }
  };

  const value = useMemo<Session>(
    () => ({
      playerId,
      user,
      authReady,
      applyAuth,
      logout,
      config,
      configError,
      nickname,
      handleNickname,
      joinCode,
      setJoinCode,
      room,
      error,
      busy,
      busyKind,
      mapillaryToken: mapillaryToken ?? "",
      tokenError,
      refreshViewerToken,
      onSolo,
      onCreate,
      onRankedSolo,
      onRankedCreate,
      onDaily,
      onJoin,
      onLeave,
      onSettings,
      onReady,
      onTeam,
      onStart,
      onGuess,
      onViewReady,
      onContinue,
      onRematch,
      rematchLobby,
      tryEnterCode,
      rankedPb,
      dailyResult,
      personalBest,
      recordFinishedMatch: async () => {
        if (!room || room.phase !== "final") return;
        await recordMatch(room.code);
        if (room.ranked) {
          const res = await recordRankedScore(room.code);
          if (res.ok && res.bestScore != null) {
            setRankedPb({
              improved: Boolean(res.improved),
              bestScore: res.bestScore,
            });
            setPersonalBest(res.bestScore);
          }
        }
        if (room.daily) {
          const res = await recordDailyScore(room.code);
          if (res.ok && res.bestScore != null) {
            setDailyResult({
              improved: Boolean(res.improved),
              bestScore: res.bestScore,
              place: res.place,
              total: res.total,
              dayKey: res.dayKey ?? room.dayKey ?? undefined,
            });
          }
        }
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      playerId,
      user,
      authReady,
      config,
      configError,
      nickname,
      joinCode,
      room,
      error,
      busy,
      busyKind,
      mapillaryToken,
      tokenError,
      refreshViewerToken,
      rankedPb,
      dailyResult,
      personalBest,
      rematchLobby,
    ],
  );

  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

function HomeRoute() {
  const s = useSession();
  const [recentMatches, setRecentMatches] = useState<
    Awaited<ReturnType<typeof fetchMatchHistory>>
  >([]);
  const userId = s.user?.id ?? null;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void fetchMatchHistory()
      .then((rows) => {
        if (!cancelled) setRecentMatches(rows.slice(0, 5));
      })
      .catch(() => {
        if (!cancelled) setRecentMatches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (s.room) {
    return <Navigate to={`/r/${s.room.code}`} replace />;
  }
  if (s.busy) {
    const copy = busyBootCopy(s.busyKind ?? "room");
    return <BootScreen label={copy.label} detail={copy.detail} />;
  }
  return (
    <Home
      nickname={s.nickname}
      onNickname={s.handleNickname}
      nicknameLocked={Boolean(s.user)}
      joinCode={s.joinCode}
      onJoinCode={s.setJoinCode}
      error={s.error ?? s.configError}
      hasMapillary={s.config?.hasMapillary ?? true}
      signedIn={Boolean(s.user)}
      userEmail={s.user?.email ?? null}
      userNickname={s.user?.nickname ?? null}
      personalBest={s.personalBest}
      recentMatches={userId ? recentMatches : []}
      onSolo={() => {
        if (!s.busy) void s.onSolo();
      }}
      onCreate={() => {
        if (!s.busy) void s.onCreate();
      }}
      onRankedSolo={() => {
        if (!s.busy) void s.onRankedSolo();
      }}
      onRankedCreate={() => {
        if (!s.busy) void s.onRankedCreate();
      }}
      onDaily={() => {
        if (!s.busy) void s.onDaily();
      }}
      onJoin={() => {
        if (!s.busy) void s.onJoin();
      }}
      onLogout={() => {
        void s.logout();
      }}
      dailyDayKey={utcDayKey()}
    />
  );
}

function RoomRoute() {
  const { code = "" } = useParams();
  const s = useSession();
  const upper = code.trim().toUpperCase();
  const [attempted, setAttempted] = useState<string | null>(null);
  // Nickname already known before this link was opened — a saved guest name,
  // frozen at mount, or (once auth resolves) a signed-in account name.
  // Deliberately NOT `s.nickname` live: that state mirrors every keystroke on
  // the Home nickname field, so gating on it directly re-fires this effect on
  // the very first character a new player types and auto-submits a join with
  // just that one letter.
  const [savedNickAtLoad] = useState(() => getNickname().trim());
  const hasNick = Boolean(s.user) || Boolean(savedNickAtLoad);

  useEffect(() => {
    if (!upper) return;
    s.setJoinCode(upper);
    if (s.room?.code === upper) return;
    if (!hasNick) return;

    let cancelled = false;
    void s.tryEnterCode(upper).finally(() => {
      if (!cancelled) setAttempted(upper);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upper, hasNick]);

  const awaitingJoin =
    Boolean(upper) && !s.room && hasNick && attempted !== upper;

  if (awaitingJoin || (s.busy && s.room?.code !== upper)) {
    const copy = busyBootCopy(s.busyKind ?? "join");
    return <BootScreen label={copy.label} detail={copy.detail} />;
  }

  if (!s.room) {
    if (s.busy) {
      const copy = busyBootCopy(s.busyKind ?? "room");
      return <BootScreen label={copy.label} detail={copy.detail} />;
    }
    return (
      <Home
        nickname={s.nickname}
        onNickname={s.handleNickname}
        nicknameLocked={Boolean(s.user)}
        joinCode={upper || s.joinCode}
        onJoinCode={s.setJoinCode}
        error={
          s.error ??
          s.configError ??
          (upper && attempted === upper ? "Could not join room" : null)
        }
        hasMapillary={s.config?.hasMapillary ?? true}
        signedIn={Boolean(s.user)}
        userEmail={s.user?.email ?? null}
        userNickname={s.user?.nickname ?? null}
        personalBest={s.personalBest}
        onSolo={() => {
          if (!s.busy) void s.onSolo();
        }}
        onCreate={() => {
          if (!s.busy) void s.onCreate();
        }}
        onRankedSolo={() => {
          if (!s.busy) void s.onRankedSolo();
        }}
        onRankedCreate={() => {
          if (!s.busy) void s.onRankedCreate();
        }}
        onDaily={() => {
          if (!s.busy) void s.onDaily();
        }}
        onJoin={() => {
          if (!s.busy) void s.onJoin(upper || s.joinCode);
        }}
        onLogout={() => {
          void s.logout();
        }}
        dailyDayKey={utcDayKey()}
      />
    );
  }

  if (s.room.phase === "lobby" || s.room.phase === "starting") {
    return (
      <Lobby
        room={s.room}
        playerId={s.playerId}
        error={s.error}
        starting={s.busy || s.room.phase === "starting"}
        rematchLobby={s.rematchLobby}
        onSettings={(patch) => {
          if (!s.busy) void s.onSettings(patch);
        }}
        onReady={(ready) => {
          if (!s.busy) void s.onReady(ready);
        }}
        onTeam={(teamId) => {
          if (!s.busy) void s.onTeam(teamId);
        }}
        onStart={() => {
          if (!s.busy && s.room?.phase === "lobby") void s.onStart();
        }}
        onLeave={s.onLeave}
      />
    );
  }

  if (!s.config) {
    return <BootScreen />;
  }

  return (
    <GameView
      mapillaryToken={s.mapillaryToken}
      tokenError={s.tokenError}
      onRetryToken={s.refreshViewerToken}
      hasMapillary={s.config.hasMapillary}
      error={s.error}
      room={s.room}
      playerId={s.playerId}
      rankedPb={s.rankedPb}
      dailyResult={s.dailyResult}
      onGuess={(g) => {
        void s.onGuess(g);
      }}
      onViewReady={() => {
        void s.onViewReady();
      }}
      onContinue={() => {
        void s.onContinue();
      }}
      onRematch={() => {
        void s.onRematch();
      }}
      onLeave={s.onLeave}
    />
  );
}

function AuthLoginRoute() {
  const s = useSession();
  return (
    <AuthPage
      mode="login"
      onAuthed={(user) => {
        s.applyAuth(user);
      }}
    />
  );
}

function AuthRegisterRoute() {
  const s = useSession();
  return (
    <AuthPage
      mode="register"
      onAuthed={(user) => {
        s.applyAuth(user);
      }}
    />
  );
}

function LeaderboardRoute() {
  return <LeaderboardPage />;
}

function DailyRoute() {
  return <DailyPage />;
}

function HistoryRoute() {
  const s = useSession();
  if (!s.authReady) {
    return (
      <div className="home">
        <div className="home__layout">
          <section className="home__card panel">
            <p className="muted">Loading…</p>
          </section>
        </div>
      </div>
    );
  }
  if (!s.user) {
    return <Navigate to="/login" replace />;
  }
  return <HistoryPage />;
}

function PoolHealthRoute() {
  const s = useSession();
  if (!s.authReady) {
    return (
      <div className="home">
        <div className="home__layout">
          <section className="home__card panel">
            <p className="muted">Loading…</p>
          </section>
        </div>
      </div>
    );
  }
  if (!isAdminEmail(s.user?.email)) {
    return <Navigate to="/" replace />;
  }
  return <PoolHealthPage />;
}

export function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/" element={<HomeRoute />} />
        <Route path="/login" element={<AuthLoginRoute />} />
        <Route path="/register" element={<AuthRegisterRoute />} />
        <Route path="/leaderboard" element={<LeaderboardRoute />} />
        <Route path="/daily" element={<DailyRoute />} />
        <Route path="/daily/:dayKey" element={<DailyRoute />} />
        <Route path="/history" element={<HistoryRoute />} />
        <Route path="/pool-health" element={<PoolHealthRoute />} />
        <Route path="/admin" element={<Navigate to="/" replace />} />
        <Route path="/r/:code" element={<RoomRoute />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionProvider>
  );
}
