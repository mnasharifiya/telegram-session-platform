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

const botUsernamePattern =
  /^[A-Za-z0-9_]{5,32}$/;

const miniAppShortNamePattern =
  /^[A-Za-z0-9_]{3,64}$/;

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

function bytesToBase64Url(
  bytes: Uint8Array,
): string {
  const binary = Array.from(
    bytes,
    (byte) => String.fromCharCode(byte),
  ).join("");

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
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

  const parameters =
    new URLSearchParams(initData);

  const receivedHash =
    parameters.get("hash");

  const authDateRaw =
    parameters.get("auth_date");

  const userRaw =
    parameters.get("user");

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
    .sort(([firstKey], [secondKey]) =>
      firstKey.localeCompare(secondKey)
    )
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

  return user;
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

function requireUuid(
  value: unknown,
  fieldName: string,
): string {
  if (
    typeof value !== "string" ||
    !uuidPattern.test(value)
  ) {
    throw new HttpError(
      400,
      `${fieldName} must be a valid UUID.`,
    );
  }

  return value.toLowerCase();
}

function requireInteger(
  value: unknown,
  fieldName: string,
  minimum: number,
  maximum: number,
): number {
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

    const telegramUser =
      await validateTelegramInitData(
        initData,
        botToken,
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

    const sessionId = requireUuid(
      body.sessionId,
      "Session ID",
    );

    const expiresInHours =
      requireInteger(
        body.expiresInHours ?? 168,
        "Expiry",
        1,
        720,
      );

    const maxUses =
      requireInteger(
        body.maxUses ?? 1,
        "Maximum uses",
        1,
        100,
      );

    const supabaseUrl =
      Deno.env.get("SUPABASE_URL");

    if (!supabaseUrl) {
      throw new Error(
        "Supabase project URL is unavailable.",
      );
    }

    const inviteTokenSecret =
      Deno.env.get(
        "INVITE_TOKEN_SECRET",
      );

    if (
      !inviteTokenSecret ||
      inviteTokenSecret.length < 32
    ) {
      throw new Error(
        "Invitation-token configuration is unavailable.",
      );
    }

    const botUsername =
      Deno.env.get(
        "TELEGRAM_BOT_USERNAME",
      )?.trim() ?? "";

    if (
      !botUsernamePattern.test(
        botUsername,
      )
    ) {
      throw new Error(
        "Telegram bot username configuration is invalid.",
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
      data: hostUser,
      error: hostError,
    } = await supabaseAdmin
      .from("telegram_users")
      .upsert(
        {
          telegram_user_id:
            telegramUser.id,
          username:
            telegramUser.username ?? null,
          first_name:
            telegramUser.first_name
              .trim()
              .slice(0, 100),
          last_name:
            telegramUser.last_name ?? null,
          language_code:
            telegramUser.language_code ??
            null,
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
        "Verified invite creator upsert failed",
        {
          code: hostError?.code,
          message: hostError?.message,
        },
      );

      throw new Error(
        "Unable to resolve the verified host.",
      );
    }

    const requestCanonicalForm = [
      "invite-request-v1",
      `session_id=${sessionId}`,
      `expires_in_hours=${expiresInHours}`,
      `max_uses=${maxUses}`,
    ].join("\n");

    const requestFingerprint =
      await sha256Hex(
        requestCanonicalForm,
      );

    /*
     * Deterministic HMAC generation allows a network
     * retry with the same idempotency UUID to recover
     * the same bearer token without storing plaintext.
     */
    const tokenMessage = [
      "session-invite-v1",
      `host_user_id=${hostUser.id}`,
      `session_id=${sessionId}`,
      `client_request_id=${clientRequestId}`,
      `request_fingerprint=${requestFingerprint}`,
    ].join("\n");

    const tokenBytes =
      await hmacSha256(
        encoder.encode(
          inviteTokenSecret,
        ),
        tokenMessage,
      );

    const token =
      bytesToBase64Url(tokenBytes);

    const tokenHash =
      await sha256Hex(token);

    const tokenHint =
      token.slice(0, 8);

    const expiresAt =
      new Date(
        Date.now() +
          expiresInHours *
            60 *
            60 *
            1000,
      ).toISOString();

    const {
      data: createdInvite,
      error: inviteError,
    } = await supabaseAdmin
      .rpc(
        "create_session_invite_link",
        {
          p_session_id: sessionId,
          p_created_by_user_id:
            hostUser.id,
          p_client_request_id:
            clientRequestId,
          p_request_fingerprint:
            requestFingerprint,
          p_token_hash: tokenHash,
          p_token_hint: tokenHint,
          p_token_version: 1,
          p_expires_at: expiresAt,
          p_max_uses: maxUses,
        },
      )
      .single();

    if (
      inviteError ||
      !createdInvite
    ) {
      const status =
        mapDatabaseErrorStatus(
          inviteError?.code,
        );

      console.error(
        "Invite-link creation failed",
        {
          status,
          code: inviteError?.code,
          message: inviteError?.message,
          details: inviteError?.details,
        },
      );

      if (status < 500) {
        throw new HttpError(
          status,
          inviteError?.message ??
            "The invitation could not be created.",
        );
      }

      throw new Error(
        "Unable to create the invitation.",
      );
    }

    const startParameter =
      `i1_${token}`;

    const configuredShortName =
      Deno.env.get(
        "TELEGRAM_MINIAPP_SHORT_NAME",
      )?.trim() ?? "";

    if (
      configuredShortName &&
      !miniAppShortNamePattern.test(
        configuredShortName,
      )
    ) {
      throw new Error(
        "Telegram Mini App short-name configuration is invalid.",
      );
    }

    const miniAppPath =
      configuredShortName
        ? `${botUsername}/${configuredShortName}`
        : botUsername;

    const telegramLink =
      `https://t.me/${miniAppPath}` +
      `?startapp=${
        encodeURIComponent(
          startParameter,
        )
      }`;

    const botFallbackLink =
      `https://t.me/${botUsername}` +
      `?start=${
        encodeURIComponent(
          startParameter,
        )
      }`;

    /*
     * Prepare the invitation as a Telegram-native message.
     *
     * The secure bearer token remains inside the Open
     * Session button URL. The user never needs to copy or
     * paste the token manually.
     */
    const invitationText = [
      `${telegramUser.first_name} invited you to a Project Session`,
      "",
      createdInvite.session_title,
      "",
      `Session: ${createdInvite.reference_code}`,
      `Type: ${String(
        createdInvite.session_type,
      ).replace("_", " ")}`,
      "",
      "Open the session to review the host-approved context and respond.",
    ].join("\n");

    const preparedResponse = await fetch(
      `https://api.telegram.org/bot${botToken}/savePreparedInlineMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: telegramUser.id,

          result: {
            type: "article",

            /*
             * Inline-result IDs may be arbitrary unique
             * strings for this prepared result.
             */
            id: createdInvite.invite_link_id,

            title: `Invite to ${createdInvite.session_title}`,

            description:
              "Send this Project Session invitation",

            input_message_content: {
              message_text: invitationText,
              link_preview_options: {
                is_disabled: true,
              },
            },

            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: "Open Session",
                    url: telegramLink,
                  },
                ],
              ],
            },
          },

          /*
           * Telegram itself will present the destination
           * picker. We permit normal user chats and groups,
           * but not bots or broadcast channels.
           */
          allow_user_chats: true,
          allow_bot_chats: false,
          allow_group_chats: true,
          allow_channel_chats: false,
        }),
      },
    );

    let preparedPayload: {
      ok?: boolean;
      result?: {
        id?: string;
        expiration_date?: number;
      };
      description?: string;
    };

    try {
      preparedPayload =
        await preparedResponse.json();
    } catch {
      throw new HttpError(
        502,
        "Telegram could not prepare the invitation message.",
      );
    }

    if (
      !preparedResponse.ok ||
      !preparedPayload.ok ||
      !preparedPayload.result?.id
    ) {
      console.error(
        "Prepared Telegram invitation failed",
        {
          status: preparedResponse.status,
          description:
            preparedPayload.description ??
            "Unknown Telegram Bot API error",
        },
      );

      /*
       * The database invite has already been created
       * idempotently. Retrying create-invite with the same
       * request ID will not create another invite record.
       */
      throw new HttpError(
        502,
        "Telegram could not prepare the native invitation. Please retry.",
      );
    }

    const preparedMessageId =
      preparedPayload.result.id;

    const preparedMessageExpiresAt =
      typeof preparedPayload.result
        .expiration_date === "number"
        ? new Date(
            preparedPayload.result.expiration_date *
              1000,
          ).toISOString()
        : null;

    return jsonResponse(
      {
        ok: true,
        invite: {
          id:
            createdInvite.invite_link_id,
          sessionId:
            createdInvite.returned_session_id,
          sessionReference:
            createdInvite.reference_code,
          sessionTitle:
            createdInvite.session_title,
          sessionType:
            createdInvite.session_type,
          status:
            createdInvite.invite_status,
          tokenHint:
            createdInvite.returned_token_hint,
          maxUses:
            createdInvite.returned_max_uses,
          useCount:
            createdInvite.use_count,
          expiresAt:
            createdInvite.expires_at,
          createdAt:
            createdInvite.created_at,
          startParameter,
          telegramLink,
          botFallbackLink,
          preparedMessageId,
          preparedMessageExpiresAt,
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
        : "Invitation creation failed.";

    console.error(
      "Create invite failed",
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
            : "Invitation creation service failed.",
      },
      status,
      origin,
    );
  }
});
