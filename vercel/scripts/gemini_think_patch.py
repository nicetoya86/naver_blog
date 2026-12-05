"""Gemini 텍스트 노드 3개에 thinkingLevel:'minimal' 추가(생각 토큰이 출력 한도를 먹어 본문이 잘리는 문제). 멱등. --apply 로 repo+라이브 반영."""
import json, re, sys, urllib.request, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
F = ROOT / 'n8n/workflows/naver-blog-daily-publish.json'
RE = re.compile(r"(maxOutputTokens: \d+) \}, contents")
def patch(d):
    out = []
    for n in d['nodes']:
        j = n['parameters'].get('jsonBody', '')
        if 'generationConfig' in j and 'thinkingConfig' not in j and 'responseModalities' not in j:
            n['parameters']['jsonBody'] = RE.sub(r"\1, thinkingConfig: { thinkingLevel: 'minimal' } }, contents", j, count=1); out.append(n['name'])
    return out
d = json.loads(F.read_text(encoding='utf8')); print('repo', patch(d))
if '--apply' not in sys.argv: sys.exit()
F.write_text(json.dumps(d, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
env = dict(l.strip().split('=', 1) for l in (ROOT / 'vercel/.env').read_text(encoding='utf8').splitlines() if '=' in l and not l.startswith('#'))
base = f"https://fastlane12.app.n8n.cloud/api/v1/workflows/{env['N8N_WF_ID']}"
def call(m, body=None):
    return json.load(urllib.request.urlopen(urllib.request.Request(base, method=m, data=body and json.dumps(body).encode(), headers={'X-N8N-API-KEY': env['N8N_API_KEY'], 'Content-Type': 'application/json'})))
live = call('GET'); print('live', patch(live))
keep = {'executionOrder', 'timezone', 'saveManualExecutions', 'saveExecutionProgress', 'executionTimeout', 'errorWorkflow'}
call('PUT', {'name': live['name'], 'nodes': live['nodes'], 'connections': live['connections'], 'settings': {k: v for k, v in live['settings'].items() if k in keep}}); print('ok')
