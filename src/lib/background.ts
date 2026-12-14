import { waitUntil } from '@vercel/functions';

/** Keep working after the HTTP response is sent. On Vercel this uses waitUntil. */
export function deferBackground(task: Promise<unknown>) {
  try {
    waitUntil(task);
  } catch (err) {
    console.error('waitUntil failed', err);
  }
}
