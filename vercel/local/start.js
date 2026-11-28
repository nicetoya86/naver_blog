// 로컬 서버 + trycloudflare 터널 기동 후, 새 터널 URL을 n8n 워크플로우 'Playwright 발행' 노드에 자동 반영.
// 사용: cd vercel && node --env-file=.env local/start.js
// .env 필요: N8N_API_KEY, N8N_WF_ID(기본 KyMi8Nw6RA8waY6i), PORT(기본 8899), N8N_BASE(기본 fastlane12.app.n8n.cloud)
// ponytail: 터널 죽으면 5초 후 재기동+재동기화. 지수 백오프/헬스체크는 필요해지면 추가.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { parseEnv } = require('util');
// 서버 재기동 때마다 .env를 새로 읽어 자식에 덮어씀(부모 env가 낡아도 쿠키 갱신 반영)
const freshEnv = () => parseEnv(fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8'));

const PORT = process.env.PORT || '8899';
const BASE = `https://${process.env.N8N_BASE || 'fastlane12.app.n8n.cloud'}/api/v1`;
const WF = process.env.N8N_WF_ID || 'KyMi8Nw6RA8waY6i';
const KEY = process.env.N8N_API_KEY;
const CF = process.env.CLOUDFLARED || 'C:/Program Files (x86)/cloudflared/cloudflared.exe';
const NODE_NAME = 'Playwright 발행';

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function syncN8n(tunnel) {
  if (!KEY) return log('N8N_API_KEY 없음 -> n8n URL 동기화 생략:', tunnel);
  const h = { 'X-N8N-API-KEY': KEY, 'Content-Type': 'application/json' };
  const r = await fetch(`${BASE}/workflows/${WF}`, { headers: h });
  if (!r.ok) throw new Error(`GET workflow ${r.status}`);
  const wf = await r.json();
  const node = wf.nodes.find((n) => n.name === NODE_NAME);
  if (!node) throw new Error(`노드 없음: ${NODE_NAME}`);
  const url = `${tunnel}/api/publish`;
  if (node.parameters.url === url) return log('n8n URL 이미 최신');
  node.parameters.url = url;
  const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: { executionOrder: wf.settings?.executionOrder || 'v1' } };
  const p = await fetch(`${BASE}/workflows/${WF}`, { method: 'PUT', headers: h, body: JSON.stringify(body) });
  if (!p.ok) throw new Error(`PUT workflow ${p.status} ${(await p.text()).slice(0, 200)}`);
  log('n8n URL 갱신:', url);
}

function startServer() {
  const s = spawn(process.execPath, ['--env-file=.env', 'local/server.js'], { cwd: path.join(__dirname, '..'), stdio: 'inherit', env: { ...process.env, ...freshEnv(), PORT } });
  s.on('exit', (c) => { log('server 종료', c, '-> 5초 후 재기동'); setTimeout(startServer, 5000); });
}

function startTunnel() {
  const t = spawn(CF, ['tunnel', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let done = false;
  const onData = (d) => {
    const m = !done && /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(d.toString());
    if (m) { done = true; log('터널:', m[0]); syncN8n(m[0]).catch((e) => log('n8n 동기화 실패:', e.message)); }
  };
  t.stdout.on('data', onData);
  t.stderr.on('data', onData); // cloudflared 로그는 stderr
  t.on('exit', (c) => { log('cloudflared 종료', c, '-> 5초 후 재기동'); setTimeout(startTunnel, 5000); });
}

startServer();
startTunnel();
