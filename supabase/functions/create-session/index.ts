import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { createClient } from "npm:@supabase/supabase-js@2";

type TelegramUser = {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
};

type SessionType = "casual" | "professional";

type RetentionPolicy =
  | "expire"
  | "closed_record";

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const encoder = new TextEncoder();

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;


const allowedOrigins = new Set(
  (
    Deno.env.get("TELEGRAM_ALLOWED_ORIGINS") ??
    "https://telegram-session-platform.vercel.app,http://localhost:5173"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

function getCorsHeaders(origin: string | null) {
  const allowedOrigin =
    origin && allowedOrigins.has(origin)
      ? origin
      : "https://telegram-session-platform.vercel.app";

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "content-type, idempotency-key",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  origin: string | null,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: getCorsHeaders(origin),
  });
}

async function hmacSha256(
  key: Uint8Array,
  message: string,
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    encoder.encode(message),
  );

  return new Uint8Array(signature);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) =>
      byte.toString(16).padStart(2, "0")
    )
    .join("");
}

function constantTimeEqual(
  first: string,
  second: string,
): boolean {
  if (first.length !== second.length) {
    return false;
  }

  let difference = 0;

  for (
    let index = 0;
    index < first.length;
    index += 1
  ) {
    difference |=
      first.charCodeAt(index) ^
      second.charCodeAt(index);
  }

  return difference === 0;
}

async function validateTelegramInitData(
  initData: string,
  botToken: string,
): Promise<TelegramUser> {
  if (!initData || initData.length > 20_000) {
    throw new HttpError(
      401,
      "Invalid Telegram initialization data.",
    );
  }

  const parameters = new URLSearchParams(initData);

  const receivedHash = parameters.get("hash");
  const authDateRaw = parameters.get("auth_date");
  const userRaw = parameters.get("user");

  if (
    !receivedHash ||
    !authDateRaw ||
    !userRaw
  ) {
    throw new HttpError(
      401,
      "Telegram initialization data is incomplete.",
    );
  }

  const dataCheckString = [
    ...parameters.entries(),
  ]
    .filter(([key]) => key !== "hash")
    .sort(([firstKey], [secondKey]) => {
      if (firstKey < secondKey) {
        return -1;
      }

      if (firstKey > secondKey) {
        return 1;
      }

      return 0;
    })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmacSha256(
    encoder.encode("WebAppData"),
    botToken,
  );

  const calculatedHash = bytesToHex(
    await hmacSha256(
      secretKey,
      dataCheckString,
    ),
  );

  if (
    !constantTimeEqual(
      calculatedHash,
      receivedHash.toLowerCase(),
    )
  ) {
    throw new HttpError(
      401,
      "Telegram initialization signature is invalid.",
    );
  }

  const authDate = Number(authDateRaw);

  if (!Number.isInteger(authDate)) {
    throw new HttpError(
      401,
      "Telegram authentication date is invalid.",
    );
  }

  const configuredMaximumAge = Number(
    Deno.env.get(
      "TELEGRAM_INITDATA_MAX_AGE_SECONDS",
    ) ?? "3600",
  );

  const maximumAge =
    Number.isInteger(configuredMaximumAge) &&
    configuredMaximumAge > 0
      ? configuredMaximumAge
      : 3600;

  const now = Math.floor(Date.now() / 1000);

  if (
    authDate > now + 60 ||
    now - authDate > maximumAge
  ) {
    throw new HttpError(
      401,
      "Telegram initialization data has expired.",
    );
  }

  let user: TelegramUser;

  try {
    user = JSON.parse(userRaw) as TelegramUser;
  } catch {
    throw new HttpError(
      401,
      "Telegram user information is invalid.",
    );
  }

  if (
    !Number.isSafeInteger(user.id) ||
    user.id <= 0 ||
    user.is_bot === true ||
    typeof user.first_name !== "string" ||
    user.first_name.trim().length === 0
  ) {
    throw new HttpError(
      401,
      "Telegram user identity is invalid.",
    );
  }

  return user;
}

function getSupabaseAdminKey(): string {
  const serviceRoleKey = Deno.env.get(
    "SUPABASE_SERVICE_ROLE_KEY",
  );

  if (serviceRoleKey) {
    return serviceRoleKey;
  }

  const secretKeysRaw = Deno.env.get(
    "SUPABASE_SECRET_KEYS",
  );

  if (!secretKeysRaw) {
    throw new Error(
      "Supabase administrative key is unavailable.",
    );
  }

  let secretKeys: Record<string, string>;

  try {
    secretKeys = JSON.parse(
      secretKeysRaw,
    ) as Record<string, string>;
  } catch {
    throw new Error(
      "Supabase secret-key configuration is invalid.",
    );
  }

  if (!secretKeys.default) {
    throw new Error(
      "Default Supabase secret key is unavailable.",
    );
  }

  return secretKeys.default;
}

function requireTrimmedString(
  value: unknown,
  fieldName: string,
  minimumLength: number,
  maximumLength: number,
): string {
  if (typeof value !== "string") {
    throw new HttpError(
      400,
      `${fieldName} is required.`,
    );
  }

  const result = value.trim();

  if (
    result.length < minimumLength ||
    result.length > maximumLength
  ) {
    throw new HttpError(
      400,
      `${fieldName} must be between ${minimumLength} and ${maximumLength} characters.`,
    );
  }

  return result;
}

function optionalTrimmedString(
  value: unknown,
  fieldName: string,
  maximumLength: number,
): string | null {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return null;
  }

  if (typeof value !== "string") {
    throw new HttpError(
      400,
      `${fieldName} must be text.`,
    );
  }

  const result = value.trim();

  if (!result) {
    return null;
  }

  if (result.length > maximumLength) {
    throw new HttpError(
      400,
      `${fieldName} must not exceed ${maximumLength} characters.`,
    );
  }

  return result;
}

function optionalInteger(
  value: unknown,
  fieldName: string,
  minimum: number,
  maximum: number,
): number | null {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return null;
  }

  const parsed =
    typeof value === "number"
      ? value
      : Number(value);

  if (
    !Number.isInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    throw new HttpError(
      400,
      `${fieldName} must be an integer between ${minimum} and ${maximum}.`,
    );
  }

  return parsed;
}

function parseScheduledAt(
  value: unknown,
): string | null {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return null;
  }

  if (typeof value !== "string") {
    throw new HttpError(
      400,
      "Scheduled date and time are invalid.",
    );
  }

  const parsedDate = new Date(value);

  if (Number.isNaN(parsedDate.getTime())) {
    throw new HttpError(
      400,
      "Scheduled date and time are invalid.",
    );
  }

  return parsedDate.toISOString();
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");

  if (origin && !allowedOrigins.has(origin)) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Origin is not allowed.",
      }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: getCorsHeaders(origin),
    });
  }

  if (request.method !== "POST") {
    return jsonResponse(
      {
        ok: false,
        error: "Method not allowed.",
      },
      405,
      origin,
    );
  }

  try {
    let body: Record<string, unknown>;

    try {
      body =
        await request.json() as Record<
          string,
          unknown
        >;
    } catch {
      throw new HttpError(
        400,
        "Request body must contain valid JSON.",
      );
    }

    const initData =
      typeof body.initData === "string"
        ? body.initData
        : "";

    const botToken = Deno.env.get(
      "TELEGRAM_BOT_TOKEN",
    );

    if (!botToken) {
      throw new Error(
        "Telegram bot configuration is unavailable.",
      );
    }

    /*
     * Identity is validated before any database
     * operation or session data is trusted.
     */
    const telegramUser =
      await validateTelegramInitData(
        initData,
        botToken,
      );

    /*
     * The client must reuse this UUID when retrying
     * the same session-creation operation.
     */
    const clientRequestId =
      request.headers
        .get("idempotency-key")
        ?.trim() ?? "";

    if (!uuidPattern.test(clientRequestId)) {
      throw new HttpError(
        400,
        "A valid Idempotency-Key UUID is required.",
      );
    }

    const sessionType = body.sessionType;

    if (
      sessionType !== "casual" &&
      sessionType !== "professional"
    ) {
      throw new HttpError(
        400,
        "Session type must be casual or professional.",
      );
    }

    const title = requireTrimmedString(
      body.title,
      "Title",
      3,
      100,
    );

    const contextCapsule =
      requireTrimmedString(
        body.contextCapsule,
        "Context Capsule",
        10,
        500,
      );

    const organization =
      optionalTrimmedString(
        body.organization,
        "Organization",
        120,
      );

    const agenda = optionalTrimmedString(
      body.agenda,
      "Agenda",
      5000,
    );

    const scheduledAt = parseScheduledAt(
      body.scheduledAt,
    );

    const durationMinutes = optionalInteger(
      body.durationMinutes,
      "Duration",
      5,
      480,
    );

    const expiresAfterHours = optionalInteger(
      body.expiresAfterHours,
      "Expiry",
      1,
      720,
    );

    const requestedRetention =
      body.retentionPolicy;

    let retentionPolicy: RetentionPolicy;

    if (
      requestedRetention === undefined ||
      requestedRetention === null ||
      requestedRetention === ""
    ) {
      retentionPolicy =
        sessionType === "professional"
          ? "closed_record"
          : "expire";
    } else if (
      requestedRetention === "expire" ||
      requestedRetention === "closed_record"
    ) {
      retentionPolicy = requestedRetention;
    } else {
      throw new HttpError(
        400,
        "Retention policy is invalid.",
      );
    }

    if (
      sessionType === "professional" &&
      !scheduledAt
    ) {
      throw new HttpError(
        400,
        "Professional meetings require a scheduled date and time.",
      );
    }

    if (
      sessionType === "professional" &&
      durationMinutes === null
    ) {
      throw new HttpError(
        400,
        "Professional meetings require a duration.",
      );
    }

    if (
      sessionType === "casual" &&
      expiresAfterHours === null
    ) {
      throw new HttpError(
        400,
        "Casual conversations require an expiry period.",
      );
    }

    const supabaseUrl = Deno.env.get(
      "SUPABASE_URL",
    );

    if (!supabaseUrl) {
      throw new Error(
        "Supabase project URL is unavailable.",
      );
    }

    const supabaseAdmin = createClient(
      supabaseUrl,
      getSupabaseAdminKey(),
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      },
    );

    /*
     * Upsert the verified Telegram account so this
     * endpoint also works independently of the
     * telegram-auth endpoint.
     */
    const {
      data: hostUser,
      error: hostError,
    } = await supabaseAdmin
      .from("telegram_users")
      .upsert(
        {
          telegram_user_id: telegramUser.id,
          username:
            telegramUser.username ?? null,
          first_name:
            telegramUser.first_name
              .trim()
              .slice(0, 100),
          last_name:
            telegramUser.last_name ?? null,
          language_code:
            telegramUser.language_code ?? null,
          photo_url:
            telegramUser.photo_url ?? null,
        },
        {
          onConflict: "telegram_user_id",
        },
      )
      .select("id")
      .single();

    if (hostError || !hostUser) {
      console.error(
        "Verified host upsert failed",
        {
          code: hostError?.code,
          message: hostError?.message,
        },
      );

      throw new Error(
        "Unable to resolve the verified host.",
      );
    }

    const {
      data: createdSession,
      error: sessionError,
    } = await supabaseAdmin
      .rpc("create_session_draft", {
        p_host_user_id: hostUser.id,
        p_client_request_id:
          clientRequestId,
        p_session_type:
          sessionType as SessionType,
        p_title: title,
        p_context_capsule:
          contextCapsule,
        p_organization:
          sessionType === "professional"
            ? organization
            : null,
        p_agenda:
          sessionType === "professional"
            ? agenda
            : null,
        p_scheduled_at:
          sessionType === "professional"
            ? scheduledAt
            : null,
        p_duration_minutes:
          sessionType === "professional"
            ? durationMinutes
            : null,
        p_expires_after_hours:
          sessionType === "casual"
            ? expiresAfterHours
            : null,
        p_retention_policy:
          retentionPolicy,
      })
      .single();

    if (sessionError || !createdSession) {
      console.error(
        "Session draft creation failed",
        {
          code: sessionError?.code,
          message: sessionError?.message,
          details: sessionError?.details,
        },
      );

      throw new Error(
        "Unable to create the session draft.",
      );
    }

    return jsonResponse(
      {
        ok: true,
        session: {
          id: createdSession.session_id,
          referenceCode:
            createdSession.reference_code,
          status: createdSession.status,
          sessionType:
            createdSession.session_type,
          title: createdSession.title,
          createdAt:
            createdSession.created_at,
        },
      },
      201,
      origin,
    );
  } catch (error) {
    const status =
      error instanceof HttpError
        ? error.status
        : 500;

    const message =
      error instanceof Error
        ? error.message
        : "Session creation failed.";

    console.error("Create session failed", {
      status,
      message,
    });

    return jsonResponse(
      {
        ok: false,
        error:
          status < 500
            ? message
            : "Session creation service failed.",
      },
      status,
      origin,
    );
  }
});
