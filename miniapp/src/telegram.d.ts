export {};

declare global {
  interface TelegramMiniApp {
    ready: () => void;
    expand: () => void;
    close: () => void;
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
