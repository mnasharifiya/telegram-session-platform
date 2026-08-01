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

const encoder = new TextEncoder();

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
    "Access-Control-Allow-Headers": "content-type",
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
    .map((byte) => byte.toString(16).padStart(2, "0"))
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

  for (let index = 0; index < first.length; index += 1) {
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
  authDate: number;
}> {
  if (!initData || initData.length > 20_000) {
    throw new Error("Invalid Telegram initialization data.");
  }

  const parameters = new URLSearchParams(initData);

  const receivedHash = parameters.get("hash");
  const authDateRaw = parameters.get("auth_date");
  const userRaw = parameters.get("user");

  if (!receivedHash || !authDateRaw || !userRaw) {
    throw new Error(
      "Telegram initialization data is incomplete.",
    );
  }

  const dataCheckString = [...parameters.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([firstKey], [secondKey]) =>
      firstKey.localeCompare(secondKey)
    )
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
    throw new Error(
      "Telegram initialization signature is invalid.",
    );
  }

  const authDate = Number(authDateRaw);

  if (!Number.isInteger(authDate)) {
    throw new Error(
      "Telegram authentication date is invalid.",
    );
  }

  const now = Math.floor(Date.now() / 1000);

  const maximumAge = Number(
    Deno.env.get(
      "TELEGRAM_INITDATA_MAX_AGE_SECONDS",
    ) ?? "3600",
  );

  if (
    authDate > now + 60 ||
    now - authDate > maximumAge
  ) {
    throw new Error(
      "Telegram initialization data has expired.",
    );
  }

  let user: TelegramUser;

  try {
    user = JSON.parse(userRaw) as TelegramUser;
  } catch {
    throw new Error(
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
    throw new Error(
      "Telegram user identity is invalid.",
    );
  }

  return {
    user,
    authDate,
  };
}


function getSupabaseAdminKey(): string {
  const legacyServiceRoleKey = Deno.env.get(
    "SUPABASE_SERVICE_ROLE_KEY",
  );

  if (legacyServiceRoleKey) {
    return legacyServiceRoleKey;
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
    secretKeys = JSON.parse(secretKeysRaw) as Record<
      string,
      string
    >;
  } catch {
    throw new Error(
      "Supabase secret-key configuration is invalid.",
    );
  }

  const defaultKey = secretKeys.default;

  if (!defaultKey) {
    throw new Error(
      "Default Supabase secret key is unavailable.",
    );
  }

  return defaultKey;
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
    const body = await request.json();

    const initData =
      typeof body?.initData === "string"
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
     * Validate Telegram before accessing the database.
     * Invalid or empty initData must return 401.
     */
    const validation =
      await validateTelegramInitData(
        initData,
        botToken,
      );

    const supabaseUrl = Deno.env.get(
      "SUPABASE_URL",
    );

    if (!supabaseUrl) {
      throw new Error(
        "Supabase project URL is unavailable.",
      );
    }

    const supabaseAdminKey =
      getSupabaseAdminKey();

    const telegramUser = validation.user;

    const supabaseAdmin = createClient(
      supabaseUrl,
      supabaseAdminKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      },
    );

    const { data: databaseUser, error } =
      await supabaseAdmin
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
        .select(
          [
            "id",
            "telegram_user_id",
            "username",
            "first_name",
            "last_name",
            "language_code",
            "photo_url",
            "created_at",
            "updated_at",
          ].join(","),
        )
        .single();

    if (error || !databaseUser) {
      console.error(
        "Verified user database operation failed",
        {
          code: error?.code,
          message: error?.message,
        },
      );

      throw new Error(
        "Unable to store the verified Telegram user.",
      );
    }

    return jsonResponse(
      {
        ok: true,
        verified: true,
        user: {
          id: databaseUser.id,
          telegramUserId: String(
            databaseUser.telegram_user_id,
          ),
          username: databaseUser.username,
          firstName: databaseUser.first_name,
          lastName: databaseUser.last_name,
          languageCode:
            databaseUser.language_code,
          photoUrl: databaseUser.photo_url,
        },
        authenticatedAt: new Date(
          validation.authDate * 1000,
        ).toISOString(),
      },
      200,
      origin,
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Authentication failed.";

    const invalidTelegramData =
      message.includes("Telegram");

    console.error(
      "Telegram authentication failed",
      {
        message,
      },
    );

    return jsonResponse(
      {
        ok: false,
        error: invalidTelegramData
          ? message
          : "Authentication service failed.",
      },
      invalidTelegramData ? 401 : 500,
      origin,
    );
  }
});
