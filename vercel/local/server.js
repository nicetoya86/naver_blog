// 로컬 PC에서 Vercel 함수(api/publish, api/stats)를 그대로 실행하는 최소 서버.
// 실행: node --env-file=.env local/server.js   (.env: API_SECRET, NAVER_*, LOCAL_CHROME=1 등)
// 외부 공개는 cloudflared 터널: cloudflared tunnel --url http://localhost:3000
const http = require('http');
const routes = { '/api/publish': require('../api/publish'), '/api/stats': require('../api/stats') };

http.createServer((req, res) => {
  const handler = routes[req.url.split('?')[0]];
  if (!handler) return res.writeHead(404).end();
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', async () => {
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    res.status = (n) => { res.statusCode = n; return res; };
    // /api/publish: 터널(Cloudflare 120s 한도, 524) 회피용 — 헤더 즉시 전송 + 20초마다 공백 keepalive. 상태코드가 200으로 고정되므로 실패는 본문 {error}로 판별(n8n IF 노드).
    let ka;
    if (req.url.startsWith('/api/publish')) { res.writeHead(200, { 'content-type': 'application/json' }); ka = setInterval(() => res.write(' '), 20000); res.on('close', () => clearInterval(ka)); }
    res.json = (o) => { clearInterval(ka); if (!res.headersSent) res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    try { await handler(req, res); } catch (e) { if (!res.writableEnded) res.status(500).json({ error: String(e.message || e) }); }
  });
}).listen(process.env.PORT || 3000, () => console.log('listening', process.env.PORT || 3000));
