import { Sha256 } from "@aws-crypto/sha256-js";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

/**
 * Built once per Lambda container (module scope), not per invocation — same
 * pattern dynamo.ts already uses for its DynamoDB client. Rebuilding the
 * signer (and its credential-provider chain) on every call added a fixed
 * chunk of latency to every guess/action, on top of the network round trip
 * this call already needs — pure overhead on the path other players wait on
 * to see a room update.
 */
const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
const signer = region
  ? new SignatureV4({
      credentials: fromNodeProviderChain(),
      region,
      service: "appsync",
      sha256: Sha256,
    })
  : null;

/**
 * Notify AppSync subscribers after a direct DynamoDB write.
 * Room.onUpdate only fires for GraphQL mutations, not raw PutCommand.
 */
export async function publishRoomUpdate(item: {
  code: string;
  version: number;
  publicState: unknown;
  updatedAt: string;
}): Promise<void> {
  const endpoint = process.env.AMPLIFY_DATA_GRAPHQL_ENDPOINT;
  if (!endpoint) {
    console.warn(
      "[publish] AMPLIFY_DATA_GRAPHQL_ENDPOINT missing — subscribers will rely on sync poll",
    );
    return;
  }

  if (!signer) {
    console.warn("[publish] AWS_REGION missing — skip AppSync publish");
    return;
  }

  // The Room model has no `state` field at all (ADR-014) — private engine state
  // lives in the RoomPrivate table. This mutation is public fan-out only.
  const query = /* GraphQL */ `
    mutation PublishRoom($input: UpdateRoomInput!) {
      updateRoom(input: $input) {
        code
        version
        publicState
        updatedAt
      }
    }
  `;

  // AWSJSON fields must be JSON strings in the GraphQL variables.
  const variables = {
    input: {
      code: item.code.toUpperCase(),
      version: item.version,
      publicState: JSON.stringify(item.publicState),
      updatedAt: item.updatedAt,
    },
  };

  const url = new URL(endpoint);
  const body = JSON.stringify({ query, variables });
  const request = new HttpRequest({
    method: "POST",
    protocol: url.protocol,
    hostname: url.hostname,
    path: url.pathname,
    headers: {
      "content-type": "application/json",
      host: url.hostname,
    },
    body,
  });

  const signed = await signer.sign(request);

  const res = await fetch(endpoint, {
    method: signed.method,
    headers: signed.headers as Record<string, string>,
    body,
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("[publish] AppSync HTTP error", res.status, text);
    return;
  }

  const json = (await res.json()) as {
    errors?: { message: string }[];
  };
  if (json.errors?.length) {
    console.error("[publish] AppSync GraphQL errors", json.errors);
  }
}
