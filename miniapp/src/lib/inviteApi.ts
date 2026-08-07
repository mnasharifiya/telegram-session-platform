import {
  createIdempotencyKey,
  SessionCreationError,
} from "./sessionApi";

export type CreatedInvite = {
  id: string;
  sessionId: string;
  sessionReference: string;
  sessionTitle: string;
  sessionType: "casual" | "professional";
  status: "active" | "revoked";
  tokenHint: string;
  maxUses: number;
  useCount: number;
  expiresAt: string;
  createdAt: string;
  startParameter: string;
  telegramLink: string;
  botFallbackLink: string;
  preparedMessageId: string;
  preparedMessageExpiresAt: string | null;
};

type CreateInviteResponse = {
  ok: boolean;
  invite?: CreatedInvite;
  error?: string;
};

export type CreateInviteInput = {
  initData: string;
  sessionId: string;
  expiresInHours: number;
  maxUses: number;
};

const createInviteUrl =
  import.meta.env.VITE_CREATE_INVITE_URL?.trim() ||
  "https://ntbfswptoxcktqhwatru.supabase.co/functions/v1/create-invite";

const requestTimeoutMilliseconds = 20_000;

export function createInviteRequestId(): string {
  return createIdempotencyKey();
}

export async function createInviteLink(
  input: CreateInviteInput,
  idempotencyKey: string,
): Promise<CreatedInvite> {
  if (!createInviteUrl) {
    throw new SessionCreationError(
      "Invitation service is not configured.",
    );
  }

  if (!input.initData) {
    throw new SessionCreationError(
      "Telegram authentication is unavailable. Reopen the Mini App through the bot.",
      {
        status: 401,
      },
    );
  }

  const controller = new AbortController();

  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, requestTimeoutMilliseconds);

  try {
    const response = await fetch(createInviteUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(input),
      signal: controller.signal,
    });

    let result: CreateInviteResponse;

    try {
      result =
        (await response.json()) as CreateInviteResponse;
    } catch {
      throw new SessionCreationError(
        "The invitation service returned an invalid response.",
        {
          status: response.status,
          retryable:
            response.status === 408 ||
            response.status === 429 ||
            response.status >= 500,
        },
      );
    }

    if (
      !response.ok ||
      !result.ok ||
      !result.invite
    ) {
      throw new SessionCreationError(
        result.error ??
          "The invitation could not be created.",
        {
          status: response.status,
          retryable:
            response.status === 408 ||
            response.status === 429 ||
            response.status >= 500,
        },
      );
    }

    return result.invite;
  } catch (error) {
    if (error instanceof SessionCreationError) {
      throw error;
    }

    if (
      error instanceof Error &&
      error.name === "AbortError"
    ) {
      throw new SessionCreationError(
        "The invitation request timed out. Retrying is safe and will not create a duplicate link.",
        {
          retryable: true,
        },
      );
    }

    throw new SessionCreationError(
      "The invitation service could not be reached. Check your connection and retry.",
      {
        retryable: true,
      },
    );
  } finally {
    globalThis.clearTimeout(timeout);
  }
}
