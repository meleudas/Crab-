interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** Username Telegram-бота без @ (для посилання привʼязки t.me/<bot>?start=…). */
  readonly VITE_TELEGRAM_BOT_USERNAME?: string;
}
