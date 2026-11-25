// Edge Function: запит коду підтвердження важливого видалення і відправка листа.
// POST / (Authorization: Bearer <JWT користувача>)
//   { action, householdId, targets } → { id, expiresAt, resendAfter, preview }
// Секрети: RESEND_API_KEY (або SMTP через HTTPS-релей MAIL_WEBHOOK_URL),
// CONFIRM_EMAIL_FROM, CRAB_WEB_ORIGIN. Без ключа лист не йде (помилка email_not_configured),
// окрім CONFIRM_EMAIL_LOG=1 у розробці (код пишеться в логи функції, не в відповідь).
// CONFIRM_EMAIL_LOG сам по собі не вмикає обовʼязковість листа: прапорець у БД
// синхронізується, лише коли є відправник і транспорт (Resend або webhook).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const ACTIONS = new Set([
  'delete_household',
  'archive_account',
  'delete_transactions_bulk',
  'remove_member',
  'delete_goal',
  'delete_all_receipts',
]);

if (import.meta.main) {
  Deno.serve(async (req) => {
    const handler = createHandler((name) => Deno.env.get(name) ?? undefined);
    return handler(req);
  });
}

export function createHandler(env: (name: string) => string | undefined) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return cors(env, new Response(null, { status: 204 }));
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname.endsWith('/healthz')) {
      await syncDestructiveEmailDelivery(env);
      return new Response('ok', { status: 200 });
    }
    if (req.method !== 'POST') return json(env, { error: 'Method not allowed' }, 405);
    await syncDestructiveEmailDelivery(env);

    const supabaseUrl = env('SUPABASE_URL') ?? '';
    const anon = env('SUPABASE_ANON_KEY') ?? '';
    const service = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const auth = req.headers.get('Authorization') ?? '';
    if (!auth.toLowerCase().startsWith('bearer ') || !supabaseUrl || !anon || !service) {
      return json(env, { error: 'Unauthorized', hint: 'confirmation_invalid' }, 401);
    }

    const userClient = createClient(supabaseUrl, anon, {
      global: { headers: { Authorization: auth } },
    });
    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser();
    if (userError || !user?.id || !user.email) {
      return json(env, { error: 'Unauthorized', hint: 'confirmation_no_email' }, 401);
    }

    let body: { action?: string; householdId?: string; targets?: string[] };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json(env, { error: 'Invalid JSON' }, 400);
    }
    const action = body.action ?? '';
    const householdId = body.householdId ?? '';
    const targets = Array.isArray(body.targets) ? body.targets : [];
    if (!ACTIONS.has(action) || !householdId) {
      return json(env, { error: 'Invalid action' }, 400);
    }

    const { data: preview, error: previewError } = await userClient.rpc(
      'preview_destructive_action',
      { p_action: action, p_household_id: householdId, p_targets: targets },
    );
    if (previewError) {
      return json(
        env,
        { error: previewError.message, hint: previewError.hint ?? undefined },
        hintStatus(previewError.hint, previewError.code),
      );
    }
    const previewObj = preview as Record<string, unknown>;
    if (previewObj.requires_email === false) {
      return json(env, { id: null, preview: previewObj, requiresEmail: false });
    }

    const code = randomDigits(6);
    const linkToken = randomHex(32);
    const admin = createClient(supabaseUrl, service, { auth: { persistSession: false } });
    const { data: issued, error: issueError } = await admin.rpc(
      'issue_destructive_confirmation_plain',
      {
        p_user_id: user.id,
        p_action: action,
        p_household_id: householdId,
        p_targets: (previewObj.target_ids as string[]) ?? targets,
        p_code: code,
        p_link: linkToken,
        p_preview: previewObj,
      },
    );
    if (issueError) {
      return json(
        env,
        { error: issueError.message, hint: issueError.hint ?? undefined },
        hintStatus(issueError.hint, issueError.code),
      );
    }
    const row = Array.isArray(issued) ? issued[0] : issued;
    const rec = (row ?? {}) as {
      confirmation_id?: string;
      expires_at?: string;
      resend_after?: string;
    };
    if (!rec.confirmation_id) {
      return json(env, { error: 'Failed to issue confirmation' }, 500);
    }

    const origin = (env('CRAB_WEB_ORIGIN') ?? '').replace(/\/$/, '');
    const link = origin
      ? `${origin}/confirm-delete?id=${rec.confirmation_id}&token=${linkToken}`
      : '';
    const locale = (previewObj as { locale?: string }).locale === 'en' ? 'en' : 'uk';
    const mail = renderEmail({
      locale,
      preview: previewObj,
      code,
      link,
    });
    try {
      await sendEmail(env, user.email, mail.subject, mail.text);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'email failed';
      if (message === 'email_not_configured') {
        return json(env, { error: 'Email is not configured', hint: 'confirmation_no_email' }, 503);
      }
      return json(env, { error: 'Failed to send email' }, 502);
    }

    return json(env, {
      id: rec.confirmation_id,
      expiresAt: rec.expires_at,
      resendAfter: rec.resend_after,
      preview: previewObj,
    });
  };
}

/** Пошта «налаштована», лише якщо є відправник і транспорт. LOG-only цього не вмикає. */
export function isDestructiveEmailConfigured(env: (name: string) => string | undefined): boolean {
  const from = (env('CONFIRM_EMAIL_FROM') ?? env('MAIL_FROM') ?? '').trim();
  const transport = Boolean(
    (env('RESEND_API_KEY') ?? '').trim() || (env('MAIL_WEBHOOK_URL') ?? '').trim(),
  );
  return Boolean(from && transport);
}

/** service_role виставляє private.app_config. Помилка синхронізації не валить запит. */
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
    // healthz / видача коду не повинні падати через прапорець
  }
}

function hintStatus(hint: string | undefined, code: string | undefined): number {
  if (hint === 'confirmation_cooldown' || hint === 'confirmation_rate') return 429;
  if (code === '42501') return 403;
  if (code === 'P0002') return 404;
  return 400;
}

function randomDigits(n: number): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 10 ** n).padStart(n, '0');
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function renderEmail(input: {
  locale: 'uk' | 'en';
  preview: Record<string, unknown>;
  code: string;
  link: string;
}): { subject: string; text: string } {
  const name = String(input.preview.household_name ?? 'Crabs');
  const target = input.preview.target_name ? String(input.preview.target_name) : name;
  if (input.locale === 'en') {
    return {
      subject: 'Confirm a deletion in Crabs',
      text: [
        `You requested a deletion in Crabs (“${target}”).`,
        '',
        `Confirmation code: ${input.code}`,
        'It is valid for 15 minutes.',
        input.link ? `\nOr confirm with this link:\n${input.link}\n` : '',
        'If this was not you, ignore this email — nothing will be deleted.',
      ].join('\n'),
    };
  }
  return {
    subject: 'Підтвердіть видалення в Crabs',
    text: [
      `Ви запросили видалення в Crabs («${target}»).`,
      '',
      `Код підтвердження: ${input.code}`,
      'Він діє 15 хвилин.',
      input.link ? `\nАбо підтвердіть за посиланням:\n${input.link}\n` : '',
      'Якщо це були не ви, проігноруйте лист — видалення не відбудеться.',
    ].join('\n'),
  };
}

async function sendEmail(
  env: (name: string) => string | undefined,
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  const from = env('CONFIRM_EMAIL_FROM') ?? env('MAIL_FROM') ?? '';
  const resend = env('RESEND_API_KEY');
  const webhook = env('MAIL_WEBHOOK_URL');
  if (resend && from) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resend}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject, text }),
    });
    if (!res.ok) throw new Error(`resend ${res.status}`);
    return;
  }
  if (webhook && from) {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject, text }),
    });
    if (!res.ok) throw new Error(`mail webhook ${res.status}`);
    return;
  }
  if (env('CONFIRM_EMAIL_LOG') === '1') {
    console.log(JSON.stringify({ msg: 'destructive confirm email (log only)', to, subject }));
    return;
  }
  throw new Error('email_not_configured');
}

function cors(env: (name: string) => string | undefined, res: Response): Response {
  const origin = env('CRAB_WEB_ORIGIN') ?? '*';
  const headers = new Headers(res.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
  headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS, GET');
  return new Response(res.body, { status: res.status, headers });
}

function json(env: (name: string) => string | undefined, body: unknown, status = 200): Response {
  return cors(
    env,
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}
