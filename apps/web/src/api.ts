/**
 * Backend transport selector.
 * - Local: `npm run dev` → Socket.io + Express
 * - Amplify: `VITE_BACKEND=amplify` (Hosting / `npm run dev:amplify`) → AppSync
 */
import { usesAmplifyBackend } from "./backendMode";
import * as amplify from "./api.amplify";
import * as socket from "./api.socket";

const api = usesAmplifyBackend() ? amplify : socket;

export type Ack<T = unknown> = amplify.Ack<T>;
export type AuthUser = amplify.AuthUser;
export type MatchHistoryItem = amplify.MatchHistoryItem;
export type MatchRoundSnapshot = amplify.MatchRoundSnapshot;

export const createRoom = api.createRoom;
export const joinRoom = api.joinRoom;
export const rejoinRoom = api.rejoinRoom;
export const leaveRoom = api.leaveRoom;
export const updateSettings = api.updateSettings;
export const setReady = api.setReady;
export const setTeam = api.setTeam;
export const startGame = api.startGame;
export const rematch = api.rematch;
export const submitGuess = api.submitGuess;
export const markViewReady = api.markViewReady;
export const continueReveal = api.continueReveal;
export const syncRoom = api.syncRoom;
export const heartbeatRoom = api.heartbeatRoom;
export const fetchViewerToken = api.fetchViewerToken;
export const onRoomState = api.onRoomState;
export const onSocketConnect = api.onSocketConnect;
export const fetchMe = api.fetchMe;
export const registerAccount = api.registerAccount;
export const loginAccount = api.loginAccount;
export const logoutAccount = api.logoutAccount;
export const fetchMatchHistory = api.fetchMatchHistory;
export const recordMatch = api.recordMatch;
export const confirmAccount =
  "confirmAccount" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).confirmAccount
    : async () => ({ ok: false as const, error: "Not supported" });
export const resendConfirmationCode =
  "resendConfirmationCode" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).resendConfirmationCode
    : async () => ({ ok: false as const, error: "Not supported" });
export const recordRankedScore =
  "recordRankedScore" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).recordRankedScore
    : async () => ({ ok: false as const, error: "Not supported" });
export const recordDailyScore =
  "recordDailyScore" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).recordDailyScore
    : async () => ({ ok: false as const, error: "Not supported" });
export const fetchLeaderboard =
  "fetchLeaderboard" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).fetchLeaderboard
    : async () => [];
export const fetchDailyLeaderboard =
  "fetchDailyLeaderboard" in api
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (api as any).fetchDailyLeaderboard
    : async () => [];
export type LeaderboardRow = amplify.LeaderboardRow;
export type DailyLeaderboardRow = amplify.DailyLeaderboardRow;
export type ImageryReportReason = amplify.ImageryReportReason;
export type ImageryReport = amplify.ImageryReport;
export type PoolServerHealth = amplify.PoolServerHealth;

export const reportImagery = api.reportImagery;
export const fetchImageryReports = api.fetchImageryReports;
export const fetchPoolServerHealth = api.fetchPoolServerHealth;
