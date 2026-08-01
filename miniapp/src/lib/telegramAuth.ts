export type VerifiedTelegramUser = {
  id: string;
  telegramUserId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  languageCode: string | null;
  photoUrl: string | null;
};

type TelegramAuthResponse = {
  ok: boolean;
  verified?: boolean;
  user?: VerifiedTelegramUser;
  authenticatedAt?: string;
  error?: string;
};

const authenticationUrl =
  import.meta.env.VITE_TELEGRAM_AUTH_URL;

export async function authenticateTelegramUser(
  initData: string,
): Promise<VerifiedTelegramUser> {
  if (!authenticationUrl) {
    throw new Error(
      "Telegram authentication URL is not configured.",
    );
  }

  if (!initData) {
    throw new Error(
      "Telegram initialization data is unavailable.",
    );
  }

  const response = await fetch(authenticationUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      initData,
    }),
  });

  let result: TelegramAuthResponse;

  try {
    result =
      (await response.json()) as TelegramAuthResponse;
  } catch {
    throw new Error(
      "Authentication server returned an invalid response.",
    );
  }

  if (
    !response.ok ||
    !result.ok ||
    !result.verified ||
    !result.user
  ) {
    throw new Error(
      result.error ??
        "Telegram authentication failed.",
    );
  }

  return result.user;
}
