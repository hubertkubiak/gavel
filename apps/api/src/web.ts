import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Content-hashed build output (main-ABCD1234.js) — same rule as apps/web/nginx.conf. */
const HASHED = /-[a-z0-9]{8}\.(js|css|woff2?)$/i;

/** Serves the built Angular app next to the RPCs, so one container needs no nginx or CORS. */
export async function registerWeb(app: FastifyInstance, root: string): Promise<void> {
  await app.register(fastifyStatic, {
    root,
    setHeaders: (reply, path) => {
      if (HASHED.test(path)) {
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });

  // SPA fallback for Angular routes. Only for page navigations: a missing script or an
  // unknown RPC must stay a 404 instead of returning HTML.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && req.headers.accept?.includes('text/html')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not Found' });
  });
}
