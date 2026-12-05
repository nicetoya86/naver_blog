"""본문 생성(NIM) 노드 프롬프트에 한국어 AI 문체 금지 규칙 삽입. 멱등. 기본 dry-run, --apply로 repo JSON + 라이브 n8n 반영.
필요: vercel/.env 의 N8N_API_KEY, N8N_WF_ID"""
import json, os, sys, urllib.request, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
F = ROOT / 'n8n/workflows/naver-blog-daily-publish.json'
NODE = '본문 생성 (NIM)'
ANCHOR = '글이 끝난 뒤 맨 아래에 아래 4줄을 덧붙여.'
RULE = ("문체 규칙(AI 티 제거): 연결어 '또한·더 나아가·결과적으로·전반적으로·궁극적으로·이를 통해'로 문장을 잇지 말고 앞뒤 문장의 실제 관계(그래서·하지만·예를 들어)를 쓰거나 생략할 것. "
        "'살펴보겠습니다·알아보겠습니다·다음과 같습니다' 같은 소제목 뒤 예고 문장 없이 바로 내용으로 시작할 것. "
        "'혁신적·획기적·강력한·완벽한' 같은 칭찬은 구체적 근거 없이 쓰지 말 것. "
        "'~가 기대됩니다·성장해 나갈 것입니다' 같은 막연한 긍정 결론과 '물론입니다·도움이 되었으면' 같은 챗봇 말투를 쓰지 말고 마무리는 독자가 바로 할 행동 한 가지로 끝낼 것. "
        "'~할 수 있습니다·~가 제공됩니다·~가 가능합니다' 반복을 피하고 '누가 무엇을 한다'로 쓸 것. "
        "같은 길이·구조의 문장을 세 번 이상 연달아 쓰지 말고 짧은 문장과 긴 문장을 섞을 것. ")

def patch(nodes):
    n = next(x for x in nodes if x['name'] == NODE)
    js = n['parameters']['jsonBody']
    if RULE in js: return 0, 'already'
    assert js.count(ANCHOR) == 1 and '`' not in RULE and '${' not in RULE and '"' not in RULE and chr(92) not in RULE
    n['parameters']['jsonBody'] = js.replace(ANCHOR, RULE + ANCHOR)
    return len(RULE), 'patched'

d = json.loads(F.read_text(encoding='utf8'))
add, st = patch(d['nodes'])
print(f'repo: {st} (+{add}자)')
if '--apply' not in sys.argv: sys.exit(print('dry-run. --apply로 적용'))
if st == 'patched':
    F.write_text(json.dumps(d, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
env = dict(l.strip().split('=', 1) for l in (ROOT / 'vercel/.env').read_text(encoding='utf8').splitlines() if '=' in l and not l.startswith('#'))
base = f"https://{env.get('N8N_BASE','fastlane12.app.n8n.cloud')}/api/v1/workflows/{env.get('N8N_WF_ID','KyMi8Nw6RA8waY6i')}"
def call(m, body=None):
    r = urllib.request.Request(base, method=m, data=body and json.dumps(body).encode(), headers={'X-N8N-API-KEY': env['N8N_API_KEY'], 'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(r))
live = call('GET')
(ROOT / 'vercel/local/backup_before_humanizer.json').write_text(json.dumps(live, ensure_ascii=False), encoding='utf8')
add, st = patch(live['nodes'])
print(f'live: {st} (+{add}자)')
if st == 'patched':
    keep = {'executionOrder', 'timezone', 'saveManualExecutions', 'saveExecutionProgress', 'executionTimeout', 'errorWorkflow'}
    call('PUT', {'name': live['name'], 'nodes': live['nodes'], 'connections': live['connections'], 'settings': {k: v for k, v in live['settings'].items() if k in keep}})
    print('live PUT ok')
