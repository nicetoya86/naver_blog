"""본문 생성 프롬프트에 제목 길이 교정 규칙 추가. 멱등. --apply로 repo+live 반영."""
import json, sys, urllib.request, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
F = ROOT / 'n8n/workflows/naver-blog-daily-publish.json'
A = '마크다운 기호'
ADD = '5) 첫 줄(제목)이 공백 포함 40자를 넘거나 영문 기사 제목이면 핵심 의미만 살려 15~38자 한국어 제목으로 고칠 것(이 규칙만 규칙 1의 예외). '
def patch(nodes):
    n = next(x for x in nodes if x['name'].startswith('맞춤법'))
    js = n['parameters']['jsonBody']
    if ADD in js: return 'already'
    assert js.count(A) == 1
    n['parameters']['jsonBody'] = js.replace(A, ADD + A); return 'patched'
d = json.loads(F.read_text(encoding='utf8')); st = patch(d['nodes']); print('repo', st)
if '--apply' not in sys.argv: sys.exit()
if st == 'patched': F.write_text(json.dumps(d, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
env = dict(l.strip().split('=', 1) for l in (ROOT/'vercel/.env').read_text(encoding='utf8').splitlines() if '=' in l and not l.startswith('#'))
base = f"https://{env.get('N8N_BASE','fastlane12.app.n8n.cloud')}/api/v1/workflows/{env.get('N8N_WF_ID','KyMi8Nw6RA8waY6i')}"
def call(m, b=None):
    r = urllib.request.Request(base, method=m, data=b and json.dumps(b).encode(), headers={'X-N8N-API-KEY': env['N8N_API_KEY'], 'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(r))
live = call('GET'); st = patch(live['nodes']); print('live', st)
if st == 'patched':
    keep = {'executionOrder','timezone','saveManualExecutions','saveExecutionProgress','executionTimeout','errorWorkflow'}
    call('PUT', {'name': live['name'], 'nodes': live['nodes'], 'connections': live['connections'], 'settings': {k: v for k, v in live['settings'].items() if k in keep}}); print('PUT ok')
