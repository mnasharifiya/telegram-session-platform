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

type InviteResponse =
  | "accepted"
  | "maybe"
  | "declined";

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

const inviteStartParameterPattern =
  /^i1_([A-Za-z0-9_-]{43})$/;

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
    "Access-Control-Allow-Headers":
      "content-type, idempotency-key",
    "Access-Control-Allow-Methods":
      "POST, OPTIONS",
    "Content-Type":
      "application/json; charset=utf-8",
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
  const cryptoKey =
    await crypto.subtle.importKey(
      "raw",
      key,
      {
        name: "HMAC",
        hash: "SHA-256",
      },
      false,
      ["sign"],
    );

  const signature =
    await crypto.subtle.sign(
      "HMAC",
      cryptoKey,
      encoder.encode(message),
    );

  return new Uint8Array(signature);
}

async function sha256Hex(
  value: string,
): Promise<string> {
  const digest =
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(value),
    );

  return Array.from(new Uint8Array(digest))
    .map((byte) =>
      byte.toString(16).padStart(2, "0")
    )
    .join("");
}

function bytesToHex(
  bytes: Uint8Array,
): string {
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
): Promise<{
  user: TelegramUser;
  startParameter: string;
}> {
  if (!initData || initData.length > 20_000) {
    throw new HttpError(
      401,
      "Invalid Telegram initialization data.",
    );
  }

  const parameters =
    new URLSearchParams(initData);

  const receivedHash =
    parameters.get("hash");

  const authDateRaw =
    parameters.get("auth_date");

  const userRaw =
    parameters.get("user");

  const startParameter =
    parameters.get("start_param") ?? "";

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
    .map(([key, value]) =>
      `${key}=${value}`
    )
    .join("\n");

  const secretKey =
    await hmacSha256(
      encoder.encode("WebAppData"),
      botToken,
    );

  const calculatedHash =
    bytesToHex(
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

  const now =
    Math.floor(Date.now() / 1000);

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
    user =
      JSON.parse(userRaw) as TelegramUser;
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

  return {
    user,
    startParameter,
  };
}

function getSupabaseAdminKey(): string {
  const serviceRoleKey =
    Deno.env.get(
      "SUPABASE_SERVICE_ROLE_KEY",
    );

  if (serviceRoleKey) {
    return serviceRoleKey;
  }

  const secretKeysRaw =
    Deno.env.get("SUPABASE_SECRET_KEYS");

  if (!secretKeysRaw) {
    throw new Error(
      "Supabase administrative key is unavailable.",
    );
  }

  let secretKeys: Record<string, string>;

  try {
    secretKeys =
      JSON.parse(secretKeysRaw) as Record<
        string,
        string
      >;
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

function parseInviteToken(
  startParameter: string,
): string {
  const match =
    inviteStartParameterPattern.exec(
      startParameter,
    );

  if (!match) {
    throw new HttpError(
      404,
      "Invitation is unavailable.",
    );
  }

  return match[1];
}

function parseResponseStatus(
  value: unknown,
): InviteResponse {
  if (
    value !== "accepted" &&
    value !== "maybe" &&
    value !== "declined"
  ) {
    throw new HttpError(
      400,
      "Response must be accepted, maybe, or declined.",
    );
  }

  return value;
}

function mapDatabaseErrorStatus(
  code: string | undefined,
): number {
  switch (code) {
    case "42501":
      return 403;

    case "P0002":
      return 404;

    case "55000":
      return 409;

    case "22023":
      return 400;

    default:
      return 500;
  }
}

Deno.serve(async (request: Request) => {
  const origin =
    request.headers.get("origin");

  if (
    origin &&
    !allowedOrigins.has(origin)
  ) {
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

    const action = body.action;

    if (
      action !== "resolve" &&
      action !== "respond"
    ) {
      throw new HttpError(
        400,
        "Action must be resolve or respond.",
      );
    }

    const initData =
      typeof body.initData === "string"
        ? body.initData
        : "";

    const botToken =
      Deno.env.get("TELEGRAM_BOT_TOKEN");

    if (!botToken) {
      throw new Error(
        "Telegram bot configuration is unavailable.",
      );
    }

    const validated =
      await validateTelegramInitData(
        initData,
        botToken,
      );

    /*
     * The bearer token comes only from Telegram's
     * validated start_param—not from request JSON.
     */
    const inviteToken =
      parseInviteToken(
        validated.startParameter,
      );

    const tokenHash =
      await sha256Hex(inviteToken);

    const supabaseUrl =
      Deno.env.get("SUPABASE_URL");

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

    const {
      data: verifiedUser,
      error: userError,
    } = await supabaseAdmin
      .from("telegram_users")
      .upsert(
        {
          telegram_user_id:
            validated.user.id,
          username:
            validated.user.username ?? null,
          first_name:
            validated.user.first_name
              .trim()
              .slice(0, 100),
          last_name:
            validated.user.last_name ?? null,
          language_code:
            validated.user.language_code ??
            null,
          photo_url:
            validated.user.photo_url ?? null,
        },
        {
          onConflict: "telegram_user_id",
        },
      )
      .select("id")
      .single();

    if (userError || !verifiedUser) {
      console.error(
        "Invite viewer upsert failed",
        {
          code: userError?.code,
          message: userError?.message,
        },
      );

      throw new Error(
        "Unable to resolve the verified participant.",
      );
    }

    if (action === "resolve") {
      const {
        data: preview,
        error: previewError,
      } = await supabaseAdmin
        .rpc("resolve_session_invite", {
          p_token_hash: tokenHash,
          p_user_id: verifiedUser.id,
        })
        .maybeSingle();

      if (previewError) {
        console.error(
          "Invite resolution failed",
          {
            code: previewError.code,
            message: previewError.message,
            details: previewError.details,
          },
        );

        throw new Error(
          "Unable to resolve the invitation.",
        );
      }

      if (!preview) {
        throw new HttpError(
          404,
          "Invitation is unavailable, expired, or revoked.",
        );
      }

      return jsonResponse(
        {
          ok: true,
          invite: {
            id: preview.invite_link_id,
            sessionId:
              preview.returned_session_id,
            sessionReference:
              preview.session_reference,
            title: preview.session_title,
            sessionType:
              preview.returned_session_type,
            approvedContext:
              preview.approved_context,
            organization:
              preview.organization,
            agenda: preview.agenda,
            scheduledAt:
              preview.scheduled_at,
            durationMinutes:
              preview.duration_minutes,
            expiresAt:
              preview.invite_expires_at,
            maxUses:
              preview.invite_max_uses,
            useCount:
              preview.invite_use_count,
            hasCapacity:
              preview.has_capacity,
            host: {
              firstName:
                preview.host_first_name,
              lastName:
                preview.host_last_name,
            },
            viewerRole:
              preview.viewer_role,
            currentResponse:
              preview.current_rsvp_status,
          },
        },
        200,
        origin,
      );
    }

    const responseStatus =
      parseResponseStatus(
        body.responseStatus,
      );

    const clientRequestId =
      request.headers
        .get("idempotency-key")
        ?.trim()
        .toLowerCase() ?? "";

    if (!uuidPattern.test(clientRequestId)) {
      throw new HttpError(
        400,
        "A valid Idempotency-Key UUID is required.",
      );
    }

    const requestFingerprint =
      await sha256Hex(
        [
          "invite-response-v1",
          `token_hash=${tokenHash}`,
          `user_id=${verifiedUser.id}`,
          `response_status=${responseStatus}`,
        ].join("\n"),
      );

    const {
      data: responseResult,
      error: responseError,
    } = await supabaseAdmin
      .rpc("respond_session_invite", {
        p_token_hash: tokenHash,
        p_user_id: verifiedUser.id,
        p_client_request_id:
          clientRequestId,
        p_request_fingerprint:
          requestFingerprint,
        p_response_status:
          responseStatus,
      })
      .single();

    if (
      responseError ||
      !responseResult
    ) {
      const status =
        mapDatabaseErrorStatus(
          responseError?.code,
        );

      console.error(
        "Invitation response failed",
        {
          status,
          code: responseError?.code,
          message: responseError?.message,
          details: responseError?.details,
        },
      );

      if (status < 500) {
        throw new HttpError(
          status,
          responseError?.message ??
            "Your response could not be recorded.",
        );
      }

      throw new Error(
        "Unable to record the invitation response.",
      );
    }

    return jsonResponse(
      {
        ok: true,
        response: {
          sessionId:
            responseResult.returned_session_id,
          sessionReference:
            responseResult.session_reference,
          sessionTitle:
            responseResult.session_title,
          status:
            responseResult.returned_response_status,
          useCount:
            responseResult.invite_use_count,
          maxUses:
            responseResult.invite_max_uses,
          expiresAt:
            responseResult.invite_expires_at,
          recordedAt:
            responseResult.response_recorded_at,
        },
      },
      200,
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
        : "Invitation operation failed.";

    console.error(
      "Invite RSVP request failed",
      {
        status,
        message,
      },
    );

    return jsonResponse(
      {
        ok: false,
        error:
          status < 500
            ? message
            : "Invitation service failed.",
      },
      status,
      origin,
    );
  }
});
