import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

const [target, port, policyFile] = process.argv.slice(2);
const policy = readFileSync(policyFile, 'utf8').trim();
const url = new URL(target);
const reports = [];

createServer((incoming, outgoing) => {
  if (incoming.url === '/__csp-count') {
    outgoing.writeHead(200, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify(reports));
    return;
  }
  if (incoming.url === '/__csp-report') {
    let body = '';
    incoming.on('data', (chunk) => {
      body += chunk;
    });
    incoming.on('end', () => {
      reports.push(body.slice(0, 500));
      outgoing.writeHead(204).end();
    });
    return;
  }
  const forward = request(
    {
      host: url.hostname,
      port: url.port,
      path: incoming.url,
      method: incoming.method,
      headers: { ...incoming.headers, host: url.host },
    },
    (answer) => {
      const headers = { ...answer.headers };
      delete headers['content-security-policy'];
      if (String(headers['content-type'] ?? '').includes('text/html')) {
        headers['content-security-policy'] = `${policy}; report-uri /__csp-report`;
      }
      outgoing.writeHead(answer.statusCode ?? 502, headers);
      answer.pipe(outgoing);
    },
  );
  forward.on('error', () => outgoing.writeHead(502).end());
  incoming.pipe(forward);
}).listen(Number(port), '0.0.0.0');
