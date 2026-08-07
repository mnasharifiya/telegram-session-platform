export type RsvpStatus =
  | "accepted"
  | "maybe"
  | "declined";

export type InvitePreview = {
  id: string;
  sessionId: string;
  sessionReference: string;
  title: string;
  sessionType: "casual" | "professional";
  approvedContext: string;
  organization: string | null;
  agenda: string | null;
  scheduledAt: string | null;
  durationMinutes: number | null;
  expiresAt: string;
  maxUses: number;
  useCount: number;
  hasCapacity: boolean;
  host: {
    firstName: string;
    lastName: string | null;
  };
  viewerRole: "host" | "participant" | null;
  currentResponse:
    | "pending"
    | "accepted"
    | "maybe"
    | "declined";
};

export type InviteResponseResult = {
  sessionId: string;
  sessionReference: string;
  sessionTitle: string;
  status: RsvpStatus;
  useCount: number;
  maxUses: number;
  expiresAt: string;
  recordedAt: string;
};

type ResolveInviteResponse = {
  ok: boolean;
  invite?: InvitePreview;
  error?: string;
};

type SubmitInviteResponse = {
  ok: boolean;
  response?: InviteResponseResult;
  error?: string;
};

const inviteRsvpUrl =
  import.meta.env.VITE_INVITE_RSVP_URL?.trim() ||
  "https://ntbfswptoxcktqhwatru.supabase.co/functions/v1/invite-rsvp";

const requestTimeoutMilliseconds = 20_000;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InviteRsvpError extends Error {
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
    this.name = "InviteRsvpError";
    this.status = options.status ?? null;
    this.retryable =
      options.retryable ?? false;
  }
}

function isRetryableStatus(
  status: number,
): boolean {
  return (
    status === 408 ||
    status === 429 ||
    status >= 500
  );
}

function requireServiceUrl(): string {
  if (!inviteRsvpUrl) {
    throw new InviteRsvpError(
      "Invitation service is not configured.",
    );
  }

  return inviteRsvpUrl;
}

function requireInitData(
  initData: string,
): void {
  if (!initData) {
    throw new InviteRsvpError(
      "Telegram authentication is unavailable. Reopen the invitation through Telegram.",
      {
        status: 401,
      },
    );
  }
}

async function parseJsonResponse<T>(
  response: Response,
): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new InviteRsvpError(
      "The invitation service returned an invalid response.",
      {
        status: response.status,
        retryable: isRetryableStatus(
          response.status,
        ),
      },
    );
  }
}

export function createRsvpRequestId(): string {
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

export async function resolveInvite(
  initData: string,
): Promise<InvitePreview> {
  const serviceUrl = requireServiceUrl();
  requireInitData(initData);

  const controller = new AbortController();

  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, requestTimeoutMilliseconds);

  try {
    const response = await fetch(serviceUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "resolve",
        initData,
      }),
      signal: controller.signal,
    });

    const result =
      await parseJsonResponse<ResolveInviteResponse>(
        response,
      );

    if (
      !response.ok ||
      !result.ok ||
      !result.invite
    ) {
      throw new InviteRsvpError(
        result.error ??
          "The invitation could not be opened.",
        {
          status: response.status,
          retryable: isRetryableStatus(
            response.status,
          ),
        },
      );
    }

    return result.invite;
  } catch (error) {
    if (error instanceof InviteRsvpError) {
      throw error;
    }

    if (
      error instanceof Error &&
      error.name === "AbortError"
    ) {
      throw new InviteRsvpError(
        "The invitation request timed out. Try again.",
        {
          retryable: true,
        },
      );
    }

    throw new InviteRsvpError(
      "The invitation service could not be reached. Check your connection and try again.",
      {
        retryable: true,
      },
    );
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export async function respondToInvite(
  initData: string,
  responseStatus: RsvpStatus,
  idempotencyKey: string,
): Promise<InviteResponseResult> {
  const serviceUrl = requireServiceUrl();
  requireInitData(initData);

  if (!uuidPattern.test(idempotencyKey)) {
    throw new InviteRsvpError(
      "The invitation response identifier is invalid.",
    );
  }

  const controller = new AbortController();

  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, requestTimeoutMilliseconds);

  try {
    const response = await fetch(serviceUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        action: "respond",
        initData,
        responseStatus,
      }),
      signal: controller.signal,
    });

    const result =
      await parseJsonResponse<SubmitInviteResponse>(
        response,
      );

    if (
      !response.ok ||
      !result.ok ||
      !result.response
    ) {
      throw new InviteRsvpError(
        result.error ??
          "Your invitation response could not be recorded.",
        {
          status: response.status,
          retryable: isRetryableStatus(
            response.status,
          ),
        },
      );
    }

    return result.response;
  } catch (error) {
    if (error instanceof InviteRsvpError) {
      throw error;
    }

    if (
      error instanceof Error &&
      error.name === "AbortError"
    ) {
      throw new InviteRsvpError(
        "The response timed out. Retrying is safe and will not create a duplicate RSVP.",
        {
          retryable: true,
        },
      );
    }

    throw new InviteRsvpError(
      "The invitation service could not be reached. Check your connection and retry.",
      {
        retryable: true,
      },
    );
  } finally {
    globalThis.clearTimeout(timeout);
  }
}
