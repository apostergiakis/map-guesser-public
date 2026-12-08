#!/usr/bin/env bash
# Amplify Gen 2 sandbox — always us-east-1, your Amplify credentials by default.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export AWS_REGION="${AWS_REGION:-us-east-1}"
# Local profile name for the your Amplify IAM user IAM user (see ~/.aws/credentials).
export AWS_PROFILE="${AWS_PROFILE:-default}"

echo "Amplify sandbox: AWS_PROFILE=${AWS_PROFILE} AWS_REGION=${AWS_REGION}"
echo "Resources are tagged cbqr-playground=true (amplify/backend.ts)."

exec npx ampx sandbox --once "$@"
