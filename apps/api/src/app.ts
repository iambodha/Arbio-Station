import { Hono } from 'hono';

/**
 * Builds the Hono app. Lane C adds infrastructure middleware here; endpoints that combine
 * the case core and storage are wired during integration.
 */
export const createApp = (): Hono => {
  const app = new Hono();
  app.get('/health', (c) => c.json({ status: 'ok' }));
  return app;
};
