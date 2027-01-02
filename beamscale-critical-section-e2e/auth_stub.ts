#!/usr/bin/env node
import { createServer, type ServerResponse } from 'node:http';

const TOKEN = 'e2e-token';
const SERVICE_TOKEN = '0123456789abcdef0123456789abcdef';

function reply(response: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  response.end(payload);
}

createServer((request, response) => {
  request.resume();
  const { authorization } = request.headers;
  response.on('finish', () => console.log('auth_stub:', request.method, request.url, response.statusCode));

  switch (`${request.method} ${request.url}`) {
    case 'GET /healthz':
      return reply(response, 200, { ok: true });
    case 'POST /introspect':
      if (authorization !== `Bearer ${TOKEN}`) {
        return reply(response, 401, { active: false, user_id: '', tenant_ids: [] });
      }
      return reply(response, 200, { active: true, user_id: 'e2e-user', tenant_ids: ['acme'] });
    case 'POST /security-state':
      if (authorization !== `Bearer ${SERVICE_TOKEN}`) return reply(response, 401, { error: 'unauthorized' });
      return reply(response, 200, { blocked: false });
    default:
      return reply(response, 404, { error: 'not_found' });
  }
}).listen(9191, '127.0.0.1');
