import { createClient } from 'npm:@supabase/supabase-js@2';

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};

function jsonResponse(status: number, body: Record<string, unknown>, origin?: string) {
  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', 'application/json');
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

async function hashCode(userId: string, code: string): Promise<string> {
  const data = new TextEncoder().encode(`${userId}:${code}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (request) => {
  const origin = request.headers.get('origin') ?? undefined;
  const configuredOrigin = Deno.env.get('APP_ALLOWED_ORIGIN');
  const allowedOrigins = new Set([
    'http://localhost:4200',
    'https://table-qr-gray.vercel.app',
    'http://127.0.0.1:4200',
    ...(configuredOrigin ? [configuredOrigin] : []),
  ]);

  if (origin && !allowedOrigins.has(origin)) return jsonResponse(403, { error: 'Origin is not allowed.' });
  if (request.method === 'OPTIONS') return jsonResponse(204, {}, origin);
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' }, origin);

  const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return jsonResponse(401, { error: 'Please open the link in your invitation email again.' }, origin);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const publishableKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    console.error('Required Supabase function environment variables are missing.');
    return jsonResponse(500, { error: 'Code check is unavailable right now.' }, origin);
  }

  const authClient = createClient(supabaseUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) {
    return jsonResponse(401, { error: 'Your link has expired. Ask an admin to send a new invitation.' }, origin);
  }
  const userId = authData.user.id;

  let code = '';
  try {
    const body = await request.json();
    code = typeof body?.code === 'string' ? body.code.trim() : '';
  } catch {
    return jsonResponse(400, { error: 'Enter the 6-digit code.' }, origin);
  }
  if (!/^\d{6}$/.test(code)) return jsonResponse(400, { error: 'Enter the 6-digit code.' }, origin);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: row, error: rowError } = await adminClient
    .from('staff_invite_otp')
    .select('code_hash, expires_at, failed_attempts, locked_until')
    .eq('user_id', userId)
    .maybeSingle();
  if (rowError) {
    console.error('Failed to read invite code:', rowError.message);
    return jsonResponse(500, { error: 'Could not check the code. Please try again.' }, origin);
  }
  if (!row) return jsonResponse(404, { error: 'There is no pending invitation for this account.' }, origin);

  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    return jsonResponse(429, { error: `Too many wrong tries. Please wait ${LOCK_MINUTES} minutes and try again.` }, origin);
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return jsonResponse(410, { error: 'This code has expired. Ask an admin to send a new invitation.' }, origin);
  }

  const expected = row.code_hash as string;
  const actual = await hashCode(userId, code);
  if (!sameText(expected, actual)) {
    const failed = (row.failed_attempts ?? 0) + 1;
    if (failed >= MAX_ATTEMPTS) {
      await adminClient
        .from('staff_invite_otp')
        .update({ failed_attempts: 0, locked_until: new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() })
        .eq('user_id', userId);
      return jsonResponse(429, { error: `Too many wrong tries. Please wait ${LOCK_MINUTES} minutes and try again.` }, origin);
    }
    await adminClient.from('staff_invite_otp').update({ failed_attempts: failed }).eq('user_id', userId);
    const left = MAX_ATTEMPTS - failed;
    return jsonResponse(400, { error: `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` }, origin);
  }

  const { error: activateError } = await adminClient
    .from('profiles')
    .update({ is_active: true })
    .eq('user_id', userId);
  if (activateError) {
    console.error('Failed to activate invited profile:', activateError.message);
    return jsonResponse(500, { error: 'Could not finish your account setup. Please try again.' }, origin);
  }

  await adminClient.from('staff_invite_otp').delete().eq('user_id', userId);
  return jsonResponse(200, { ok: true }, origin);
});