/** Пошта «налаштована», лише якщо є відправник і транспорт. LOG-only цього не вмикає. */
export function isDestructiveEmailConfigured(env: (name: string) => string | undefined): boolean {
  const from = (env('CONFIRM_EMAIL_FROM') ?? env('MAIL_FROM') ?? '').trim();
  const transport = Boolean(
    (env('RESEND_API_KEY') ?? '').trim() || (env('MAIL_WEBHOOK_URL') ?? '').trim(),
  );
  return Boolean(from && transport);
}

/**
 * Синхронізує private.app_config.destructive_email_delivery зі секретами функції.
 * Викликається з /healthz?deep=1, тож після появи ключів прапорець вмикається без релізу коду.
 */
export async function syncDestructiveEmailDelivery(
  env: (name: string) => string | undefined,
): Promise<void> {
  const url = (env('SUPABASE_URL') ?? '').replace(/\/$/, '');
  const service = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!url || !service) return;
  try {
    await fetch(`${url}/rest/v1/rpc/set_destructive_email_delivery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${service}`,
        apikey: service,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_enabled: isDestructiveEmailConfigured(env) }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // health не повинен падати через прапорець
  }
}
