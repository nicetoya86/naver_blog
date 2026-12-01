// 로컬 서버 + trycloudflare 터널 기동 후, 새 터널 URL을 n8n 워크플로우 'Playwright 발행' 노드에 자동 반영.
// 사용: cd vercel && node --env-file=.env local/start.js
// .env 필요: N8N_API_KEY, N8N_WF_ID(기본 KyMi8Nw6RA8waY6i), N8N_MONITOR_WF_ID(기본 tocdpbqOCXGybmI6), PORT(기본 8899), N8N_BASE(기본 fastlane12.app.n8n.cloud)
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
// 터널 URL을 반영할 (워크플로우, 노드, 경로) 목록
const TARGETS = [
  { wf: WF, node: 'Playwright 발행', path: '/api/publish' },
  { wf: process.env.N8N_MONITOR_WF_ID || 'tocdpbqOCXGybmI6', node: 'Run Stats Script', path: '/api/stats' },
];

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function syncOne(tunnel, { wf: id, node: name, path: p }) {
  const h = { 'X-N8N-API-KEY': KEY, 'Content-Type': 'application/json' };
  const r = await fetch(`${BASE}/workflows/${id}`, { headers: h });
  if (!r.ok) throw new Error(`GET workflow ${id} ${r.status}`);
  const wf = await r.json();
  const node = wf.nodes.find((n) => n.name === name);
  if (!node) throw new Error(`노드 없음: ${name}`);
  const url = `${tunnel}${p}`;
  if (node.parameters.url === url) return log(name, 'URL 이미 최신');
  node.parameters.url = url;
  const body = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: { executionOrder: wf.settings?.executionOrder || 'v1' } };
  const put = await fetch(`${BASE}/workflows/${id}`, { method: 'PUT', headers: h, body: JSON.stringify(body) });
  if (!put.ok) throw new Error(`PUT workflow ${id} ${put.status} ${(await put.text()).slice(0, 200)}`);
  log(name, 'URL 갱신:', url);
}

async function syncN8n(tunnel) {
  if (!KEY) return log('N8N_API_KEY 없음 -> n8n URL 동기화 생략:', tunnel);
  for (const t of TARGETS) await syncOne(tunnel, t).catch((e) => log(t.node, '동기화 실패:', e.message)); // 한쪽 실패가 다른 쪽을 막지 않게
}

// 예약발행 큐 채우기: PC가 켜졌을 때 향후 7일 중 주 4건 정도를 n8n 웹훅으로 생성·네이버 예약발행 걸어둠(PC 꺼져도 네이버가 게시).
// 큐(예약 일자)는 local/queue.json. ponytail: 건수 고정 4/7일, 연속일 회피·카테고리 균형은 필요해지면 추가.
const QUEUE = path.join(__dirname, 'queue.json');
let filling = false;
const kstNow = () => new Date(Date.now() + 9 * 3600e3);
async function fillQueue() {
  const hook = freshEnv().N8N_RESERVE_PATH;
  if (!KEY || !hook || filling) return;
  filling = true;
  try {
    const h = { 'X-N8N-API-KEY': KEY };
    const q = fs.existsSync(QUEUE) ? JSON.parse(fs.readFileSync(QUEUE, 'utf8')) : { dates: [] };
    const now = kstNow(), ymd = (d) => d.toISOString().slice(0, 10);
    const days = Array.from({ length: 21 }, (_, i) => ymd(new Date(now.getTime() + i * 86400000)));
    q.dates = q.dates.filter((d) => d >= days[0]); // 지난 일자 정리
    const free = days.filter((d) => !q.dates.includes(d)).sort(() => Math.random() - 0.5);
    let need = 12 - q.dates.filter((d) => days.includes(d)).length;
    log('예약 큐: 현재', q.dates.join(',') || '없음', '/ 추가 필요', Math.max(need, 0));
    for (const d of free) {
      if (need <= 0) break;
      const hh = 10 + Math.floor(Math.random() * 12), mm = 10 * Math.floor(Math.random() * 6);
      const at = `${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      if (new Date(at + ':00+09:00') < Date.now() + 40 * 60e3) continue; // 오늘이면 40분 이후 시각만
      const last = (await (await fetch(`${BASE}/executions?workflowId=${WF}&limit=1`, { headers: h })).json()).data?.[0]?.id || 0;
      const r = await fetch(`https://${process.env.N8N_BASE || 'fastlane12.app.n8n.cloud'}/webhook/${hook}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scheduledAt: at }) });
      if (!r.ok) { log('웹훅 호출 실패', r.status); break; }
      let ok = false;
      for (let i = 0; i < 100 && !ok; i++) { // 최대 ~25분 대기
        await new Promise((r2) => setTimeout(r2, 15000));
        const ex = (await (await fetch(`${BASE}/executions?workflowId=${WF}&limit=3`, { headers: h })).json()).data?.find((e) => Number(e.id) > Number(last));
        if (!ex || ['running', 'new', 'waiting'].includes(ex.status)) continue;
        const full = await (await fetch(`${BASE}/executions/${ex.id}?includeData=true`, { headers: h })).json();
        ok = ex.status === 'success' && !!full.data?.resultData?.runData?.['상태 기록']; // 실패 분기(텔레그램)로 끝나도 status는 success
        log('예약', at, ok ? '성공' : '실패(텔레그램 알림 확인)', 'exec', ex.id);
        break;
      }
      if (!ok) break; // 한 번 실패하면 중단(다음 부팅 때 재시도)
      q.dates.push(d); need--;
      fs.writeFileSync(QUEUE, JSON.stringify(q));
    }
  } catch (e) { log('예약 큐 오류:', e.message); } finally { filling = false; }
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
    if (m) { done = true; log('터널:', m[0]); syncN8n(m[0]).then(fillQueue).catch((e) => log('n8n 동기화 실패:', e.message)); }
  };
  t.stdout.on('data', onData);
  t.stderr.on('data', onData); // cloudflared 로그는 stderr
  t.on('exit', (c) => { log('cloudflared 종료', c, '-> 5초 후 재기동'); setTimeout(startTunnel, 5000); });
}

startServer();
startTunnel();
