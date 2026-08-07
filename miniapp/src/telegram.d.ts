export {};

declare global {
  interface TelegramMiniApp {
    ready: () => void;
    expand: () => void;
    close: () => void;

    /*
     * Opens Telegram's native destination-chat picker
     * for a PreparedInlineMessage created by the bot.
     */
    shareMessage?: (
      messageId: string,
      callback?: (sent: boolean) => void,
    ) => void;
    colorScheme?: "light" | "dark";
    initData?: string;
    initDataUnsafe?: {
      start_param?: string;
      user?: {
        id: number;
        first_name: string;
        last_name?: string;
        username?: string;
      };
    };
  }

  interface Window {
    Telegram?: {
      WebApp?: TelegramMiniApp;
    };
  }
}
