import { createHostedApp } from '../../service/hosted.mjs';

export const config = { api: { bodyParser: false, externalResolver: true, responseLimit: false }, maxDuration: 180 };

const ROUTE = /^(health|scan|mcp(\/[a-z0-9-]{1,32})?|auth\/[a-z/-]+|api\/[a-z0-9/-]+|r\/[0-9a-f-]+\.json)$/;
let app;

export default async function handler(req, res) {
  try {
    app ??= createHostedApp().catch(error => { app = undefined; throw error; });
    const service = await app;
    const url = new URL(req.url, 'http://localhost');
    const route = req.query?.__route ?? url.searchParams.get('__route');
    if (route !== undefined && route !== null) {
      if (typeof route !== 'string' || !ROUTE.test(route)) throw new Error('invalid_route');
      url.searchParams.delete('__route');
      req.url = `/${route}${url.search}`;
    }
    service.emit('request', req, res);
  } catch (error) {
    console.error('service_initialization_failed', error.code ?? 'configuration_or_database_error');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'service_not_ready' }));
  }
}
