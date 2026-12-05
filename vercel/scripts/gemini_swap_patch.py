"""naver-blog-daily-publish 의 NIM 노드 4개 + 응답 파서를 Gemini API로 교체. 멱등. 기본 dry-run, --apply 로 repo JSON + 라이브 n8n 반영.
노드 이름은 다른 노드의 $('...') 참조 때문에 그대로 둠."""
import json, re, sys, urllib.request, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
F = ROOT / 'n8n/workflows/naver-blog-daily-publish.json'
CRED = {'httpHeaderAuth': {'id': '2Iqv4LQ8T9fsSI7o', 'name': 'Gemini API key'}}
URL = 'https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent'
TEXT_MODEL, IMG_MODEL = 'gemini-3.5-flash', 'gemini-3.1-flash-lite-image'
TXT_RE = re.compile(r"JSON\.stringify\(\{ model: '[^']*', temperature: ([\d.]+), max_tokens: (\d+), chat_template_kwargs: \{ enable_thinking: false \}, messages: \[\{ role: 'user', content: ")
GET_TXT = "?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')"
IMG_PART = "?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData"

def patch(d):
    log = []
    for n in d['nodes']:
        p = n['parameters']; nm = n['name']
        if nm.endswith('(NIM)') and 'chat/completions' in p.get('url', ''):
            m = TXT_RE.search(p['jsonBody']); tm = re.search(r"` \}\] \}\)\s*\}\}$", p['jsonBody']); assert m and tm, nm
            mt = 4096 if int(m.group(2)) < 2000 else 8192  # gemini 3.x 는 사고 토큰도 출력 한도에 포함
            b = TXT_RE.sub(f"JSON.stringify({{ generationConfig: {{ temperature: {m.group(1)}, maxOutputTokens: {mt} }}, contents: [{{ parts: [{{ text: ", p['jsonBody'], count=1)
            p['jsonBody'] = b[:tm.start() + (len(b) - len(p['jsonBody']))] + "` }] }] }) }}"
            p['url'] = URL % TEXT_MODEL; n['credentials'] = CRED; log.append(nm)
        elif nm.startswith('이미지 생성') and 'flux' in p.get('url', ''):
            m = re.search(r"prompt: (\(\$json\.imagePrompt \|\| '[^']*'\) \+ '[^']*'), width", p['jsonBody']); assert m, nm
            p['jsonBody'] = "={{ JSON.stringify({ contents: [{ parts: [{ text: " + m.group(1) + " }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1' } } }) }}"
            p['url'] = URL % IMG_MODEL; n['credentials'] = CRED
            p.setdefault('options', {})['timeout'] = 90000; log.append(nm)
        c = p.get('jsCode')
        if c:
            c2 = re.sub(r"\?\.choices\?\.\[0\]\?\.message\?\.content", lambda m: GET_TXT, c)
            c2 = c2.replace("i.json?.artifacts?.[0]?.base64", "i.json" + IMG_PART + "?.data")
            c2 = c2.replace("`data:image/jpeg;base64,${b}`", "`data:image/png;base64,${b}`") if c2 != c and 'inlineData' in c2 else c2
            if c2 != c: p['jsCode'] = c2; log.append(nm + ' (parser)')
    assert not re.search(r'choices|artifacts', json.dumps(d['nodes'])) or log == [], 'leftover refs'
    return log

d = json.loads(F.read_text(encoding='utf8'))
if all('nvidia.com' not in n['parameters'].get('url', '') for n in d['nodes']): sys.exit('already swapped')
print('repo:', patch(d))
if '--apply' not in sys.argv: sys.exit(print('dry-run. --apply로 적용'))
F.write_text(json.dumps(d, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
env = dict(l.strip().split('=', 1) for l in (ROOT / 'vercel/.env').read_text(encoding='utf8').splitlines() if '=' in l and not l.startswith('#'))
base = f"https://{env.get('N8N_BASE','fastlane12.app.n8n.cloud')}/api/v1/workflows/{env['N8N_WF_ID']}"
def call(m, body=None):
    r = urllib.request.Request(base, method=m, data=body and json.dumps(body).encode(), headers={'X-N8N-API-KEY': env['N8N_API_KEY'], 'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(r))
live = call('GET')
(ROOT / 'vercel/local/backup_before_gemini.json').write_text(json.dumps(live, ensure_ascii=False), encoding='utf8')
print('live:', patch(live))
keep = {'executionOrder', 'timezone', 'saveManualExecutions', 'saveExecutionProgress', 'executionTimeout', 'errorWorkflow'}
call('PUT', {'name': live['name'], 'nodes': live['nodes'], 'connections': live['connections'], 'settings': {k: v for k, v in live['settings'].items() if k in keep}})
print('live PUT ok')
