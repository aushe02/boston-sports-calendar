import { handleRequest } from './http';
import { refreshCalendar, RefreshError } from './refresh';
import type { Env } from './storage';

export default {
  fetch(request, env) { return handleRequest(request, env); },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(refreshCalendar(env).catch(error => {
      console.error(JSON.stringify({ event: 'refresh-failed', category: error instanceof RefreshError ? error.category : 'internal-error' }));
      throw error;
    }));
  },
} satisfies ExportedHandler<Env>;
