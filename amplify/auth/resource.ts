import { defineAuth } from "@aws-amplify/backend";

/**
 * Optional accounts for Ranked + leaderboard.
 * Party play stays guest (API key) without Cognito.
 *
 * Google IdP — enable after secrets exist (required at synth time):
 *   1. Set Amplify secrets GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *   2. Add `externalProviders` from docs/amplify.md and redeploy
 *   3. Add Cognito domain `/oauth2/idpresponse` as Google OAuth redirect URI
 */
export const auth = defineAuth({
  loginWith: {
    email: true,
  },
  userAttributes: {
    preferredUsername: {
      mutable: true,
      required: false,
    },
    nickname: {
      mutable: true,
      required: false,
    },
  },
});
