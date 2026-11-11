// Preview the app's page in a normal browser, without Electron.
//   node tools/dev-server.js        then open http://127.0.0.1:5199
// Serves app/renderer and answers the same requests the Electron app does.
// Local only, and it cannot open terminals: that button works in the app.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handlers } = require('../app/handlers');

const PORT = Number(process.env.PORT || 5199);
const ROOT = path.join(__dirname, '..', 'app', 'renderer');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new Error('Too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    const name = decodeURIComponent(url.pathname.slice(5));
    const fn = handlers[name];
    // Only this page may call the API: no other site, no missing origin on a write.
    const origin = req.headers.origin;
    const own = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
    if (req.method !== 'POST' || !fn || (origin && !own.includes(origin))) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readBody(req);
      const result = await fn(body ? JSON.parse(body) : undefined);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: result === undefined ? null : result }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => console.log(`EVE Sell Planner preview: http://127.0.0.1:${PORT}`));
