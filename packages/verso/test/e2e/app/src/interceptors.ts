import { defineServerInterceptors } from '@verso-js/verso';

// the interceptors spec checks these in dev and in the build, because the two
// load this module in different ways
export default defineServerInterceptors([
  // answers one path, so the rest of the chain does not run
  (ctx, next) => {
    if (ctx.url.pathname === '/intercepted') {
      return new Response('intercepted', { headers: { 'Content-Type': 'text/plain' } });
    }
    return next();
  },
  // adds a header to every response from downstream
  async (_ctx, next) => {
    const res = await next();
    const changed = new Response(res.body, res);
    changed.headers.set('x-fixture-interceptor', 'yes');
    return changed;
  },
]);
