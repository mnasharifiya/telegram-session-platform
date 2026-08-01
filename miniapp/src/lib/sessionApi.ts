export type SessionType =
  | "casual"
  | "professional";

export type RetentionPolicy =
  | "expire"
  | "closed-record";

type ApiRetentionPolicy =
  | "expire"
  | "closed_record";

export type CreateSessionDraftInput = {
  initData: string;
  sessionType: SessionType;
  title: string;
  contextCapsule: string;
  organization?: string | null;
  agenda?: string | null;
  scheduledAt?: string | null;
  durationMinutes?: number | null;
  expiresAfterHours?: number | null;
  retentionPolicy: RetentionPolicy;
};

export type CreatedSession = {
  id: string;
  referenceCode: string;
  status: string;
  sessionType: SessionType;
  title: string;
  createdAt: string;
};

type CreateSessionResponse = {
  ok: boolean;
  session?: CreatedSession;
  error?: string;
};

const createSessionUrl =
  import.meta.env.VITE_CREATE_SESSION_URL?.trim();

const requestTimeoutMilliseconds = 20_000;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class SessionCreationError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      status?: number | null;
      retryable?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "SessionCreationError";
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? false;
  }
}

export function createIdempotencyKey(): string {
  if (
    typeof globalThis.crypto?.randomUUID ===
    "function"
  ) {
    return globalThis.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hexadecimal = Array.from(bytes)
    .map((value) =>
      value.toString(16).padStart(2, "0")
    )
    .join("");

  return [
    hexadecimal.slice(0, 8),
    hexadecimal.slice(8, 12),
    hexadecimal.slice(12, 16),
    hexadecimal.slice(16, 20),
    hexadecimal.slice(20),
  ].join("-");
}

function toApiRetentionPolicy(
  policy: RetentionPolicy,
): ApiRetentionPolicy {
  return policy === "closed-record"
    ? "closed_record"
    : "expire";
}

function isRetryableStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 429 ||
    status >= 500
  );
}

export async function createSessionDraft(
  input: CreateSessionDraftInput,
  idempotencyKey: string,
): Promise<CreatedSession> {
  if (!createSessionUrl) {
    throw new SessionCreationError(
      "Session creation service is not configured.",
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

  if (!uuidPattern.test(idempotencyKey)) {
    throw new SessionCreationError(
      "The session request identifier is invalid.",
    );
  }

  const controller = new AbortController();

  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, requestTimeoutMilliseconds);

  try {
    const response = await fetch(createSessionUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        initData: input.initData,
        sessionType: input.sessionType,
        title: input.title,
        contextCapsule: input.contextCapsule,
        organization:
          input.organization ?? null,
        agenda: input.agenda ?? null,
        scheduledAt:
          input.scheduledAt ?? null,
        durationMinutes:
          input.durationMinutes ?? null,
        expiresAfterHours:
          input.expiresAfterHours ?? null,
        retentionPolicy:
          toApiRetentionPolicy(
            input.retentionPolicy,
          ),
      }),
      signal: controller.signal,
    });

    let result: CreateSessionResponse;

    try {
      result =
        (await response.json()) as
          CreateSessionResponse;
    } catch {
      throw new SessionCreationError(
        "The session service returned an invalid response.",
        {
          status: response.status,
          retryable: isRetryableStatus(
            response.status,
          ),
        },
      );
    }

    if (
      !response.ok ||
      !result.ok ||
      !result.session
    ) {
      throw new SessionCreationError(
        result.error ??
          "The session draft could not be created.",
        {
          status: response.status,
          retryable: isRetryableStatus(
            response.status,
          ),
        },
      );
    }

    return result.session;
  } catch (error) {
    if (error instanceof SessionCreationError) {
      throw error;
    }

    if (
      error instanceof Error &&
      error.name === "AbortError"
    ) {
      throw new SessionCreationError(
        "The request timed out. You can retry safely without creating a duplicate session.",
        {
          retryable: true,
        },
      );
    }

    throw new SessionCreationError(
      "The session service could not be reached. Check your connection and retry.",
      {
        retryable: true,
      },
    );
  } finally {
    globalThis.clearTimeout(timeout);
  }
}
