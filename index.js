/**
 * dsh-sub-quota Host half.
 *
 * Collects subscription usage windows and prepaid balances for providers
 * already configured in DSH, and serves the sanitized, cached snapshot to
 * the same-origin Web client through two authenticated routes: a state
 * resource and a manual-refresh handler. No credential value is ever included
 * in a response or log line.
 */

import { QuotaManager } from './lib/manager.js';

export const name = 'dsh-sub-quota';
export const inject = ['webServer'];

const STATE_PATH = '/dsh-sub-quota/state';
const REFRESH_PATH = '/dsh-sub-quota/refresh';

function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function writeJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function safeMessage(error) {
  return error instanceof Error ? error.message : 'quota state unavailable';
}

export function apply(ctx) {
  const manager = new QuotaManager(ctx);

  ctx.effect(() => {
    const offState = ctx.webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      auth: 'required',
      resource: async (request) => {
        try {
          return jsonResponse(200, await manager.poll());
        } catch (error) {
          return jsonResponse(500, { ok: false, error: safeMessage(error) });
        }
      },
    });
    const offRefresh = ctx.webServer.register({
      kind: 'exact',
      path: REFRESH_PATH,
      auth: 'required',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          req.resume();
          writeJson(res, 405, { ok: false, error: 'method not allowed' }, { Allow: 'POST' });
          return;
        }
        // The refresh request has no body; discard anything sent instead of buffering it.
        req.resume();
        try {
          const state = await manager.refresh();
          writeJson(res, 200, state);
        } catch (error) {
          writeJson(res, 500, { ok: false, error: safeMessage(error) });
        }
      },
    });
    return () => {
      offRefresh();
      offState();
      manager.dispose();
    };
  }, 'dsh-sub-quota: routes');

  // Activity hints only drive refreshes while a viewer has demanded state.
  // None of these handlers awaits a network request or blocks the turn.
  ctx.on('agent/status', () => manager.markActivity());
  ctx.on('session/event', (_session, event) => {
    const type = event?.type;
    if (type === 'turn/end' || type === 'assistant/message' || type === 'tool/result') manager.markActivity();
  });
  ctx.on('subagent/start', () => manager.markActivity());
  ctx.on('subagent/end', () => manager.markActivity());
  ctx.on('workflow/start', () => manager.markActivity());
  ctx.on('workflow/end', () => manager.markActivity());
  ctx.on('credentials/reference-updated', () => {
    void manager.sync().catch(() => undefined);
  });
  ctx.on('credentials/record-updated', () => {
    void manager.sync().catch(() => undefined);
  });
}
