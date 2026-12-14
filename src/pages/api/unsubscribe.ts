import type { APIRoute } from 'astro';
import { supabaseAdmin } from '../../lib/supabase';
import { loadSubscriberByToken } from '../../lib/marketingSubscriber';

export const prerender = false;

function redirect(path: string) {
  return new Response(null, { status: 303, headers: { Location: path } });
}

async function readToken(request: Request): Promise<{ token: string; oneClick: boolean }> {
  const url = new URL(request.url);
  let token = url.searchParams.get('token') || '';
  let oneClick = false;
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    if (!token) token = String(form.get('token') || '');
    oneClick = String(form.get('List-Unsubscribe') || '') === 'One-Click';
  } else if (contentType.includes('application/json')) {
    const body = await request.json().catch(() => ({}));
    if (!token && body && typeof body.token === 'string') token = body.token;
  }
  return { token, oneClick };
}

export const POST: APIRoute = async ({ request }) => {
  const { token, oneClick } = await readToken(request);
  const lookup = await loadSubscriberByToken(token);
  if (!lookup.ok) {
    if (oneClick) return new Response(null, { status: 200 });
    return redirect('/unsubscribe?error=invalid');
  }

  const { error } = await supabaseAdmin
    .from('newsletter_subscribers')
    .update({
      email_opt_in: false,
      email_unsubscribed_at: new Date().toISOString(),
    })
    .eq('id', lookup.subscriber.id);

  if (error) {
    console.error('Unsubscribe update failed', error);
    if (oneClick) return new Response(null, { status: 500 });
    return redirect('/unsubscribe?error=save');
  }

  if (oneClick) return new Response(null, { status: 200 });
  return redirect(`/unsubscribe?done=1&token=${encodeURIComponent(token)}`);
};

export const GET: APIRoute = () =>
  new Response('Use the unsubscribe button in your email.', {
    status: 405,
    headers: { Allow: 'POST' },
  });
