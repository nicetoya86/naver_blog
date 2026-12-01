// n8n Cloud는 Execute Command 노드를 지원하지 않아, naver-publish.playwright.js를
// 이 Vercel 함수로 옮겼다. n8n의 "Playwright 발행" 노드가 draft를 파일이 아니라
// 요청 본문(JSON)으로 직접 보낸다(서버리스 환경은 n8n과 파일시스템을 공유하지 않음).
// 필수 환경변수(Vercel 프로젝트 설정): NAVER_ID, NAVER_PW, NAVER_BLOG_ID, API_SECRET
const { launchBrowser, naverLogin, checkSecret } = require('../lib/browser');

module.exports = async (req, res) => {
  if (!checkSecret(req, res)) return;

  const { NAVER_ID, NAVER_PW, NAVER_BLOG_ID } = process.env;
  if (!NAVER_BLOG_ID || (!process.env.NAVER_COOKIES && (!NAVER_ID || !NAVER_PW))) {
    res.status(500).json({ error: 'NAVER_ID, NAVER_PW, NAVER_BLOG_ID 환경변수가 필요합니다.' });
    return;
  }

  const { keyword, title, body, imageUrls, tags, visibility, category, scheduledAt } = req.body || {};
  if (!keyword || !body) {
    res.status(400).json({ error: 'keyword/body가 필요합니다.' });
    return;
  }

  // Design Ref: §4.1 node 8 제휴비중 게이트 — module-4
  // TODO: 쇼핑커넥트 연동 후 isAffiliatePost=true일 때 셀러 제공 상품 이미지/링크를
  // 본문에 삽입하는 로직 추가 (현재는 플래그만 전달받음, naver-publish.playwright.js와 동일 범위)

  const browser = await launchBrowser();
  const page = await browser.newPage();

  try {
    await naverLogin(page);

    await page.goto(`https://blog.naver.com/${NAVER_BLOG_ID}?Redirect=Write`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}); // 네이버가 가끔 idle 안 됨 -> 실패로 보지 않고 진행

    // 셀렉터는 2026-11 실제 에디터 DOM에서 확인(해시 붙은 CSS 클래스 대신 data 속성 사용).
    const frame = page.frameLocator('iframe#mainFrame');
    // 도움말 오버레이가 뜨면 닫는다(없으면 무시)
    await frame.getByRole('button', { name: '닫기' }).first().click({ timeout: 3000 }).catch(() => {});
    // 이전 발행이 중간에 끊겨 자동저장된 임시글이 있으면 복원 팝업이 뜬다 -> 취소(새 글로 시작)
    await frame.getByRole('button', { name: '취소', exact: true }).click({ timeout: 3000 }).catch(() => {});

    const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1)); // 타이핑 속도·멈춤 변칙(반복 패턴 감지 회피)
    await frame.locator('.se-documentTitle .se-text-paragraph').click();
    await page.keyboard.type(title || keyword, { delay: rnd(40, 110) }); // title 없으면 키워드(하위호환)
    await frame.locator('[data-a11y-title="본문"] .se-text-paragraph').first().click();

    // Design Ref: §4.1 node 9 — 본문을 문단 단위로 나눠 이미지를 중간중간 삽입
    // (2026-11-11 네이버 상위노출 경쟁글 벤치마킹: 이미지가 텍스트 사이사이 배치된 패턴, n8n 쪽 문단분할과 동일 기준 /\n{2,}/)
    const paragraphs = body.split(/\n{2,}/).filter((p) => p.trim());
    const urls = (Array.isArray(imageUrls) ? imageUrls : []).filter(Boolean);
    const insertAfter = new Set(
      urls.map((_, k) => Math.max(0, Math.round(((k + 1) * paragraphs.length) / (urls.length + 1)) - 1)),
    );

    // 소제목: 한 줄·40자 이하·마침표/느낌표로 안 끝나는 문단(체크리스트 isSub와 동일 기준) -> 에디터 "소제목" 문단 서식 적용
    // (2026-11-28 DOM 확인: propertyToolbar text-format 드롭다운의 button[data-value="sectionTitle"|"text"]). 실패해도 발행은 진행.
    const isSub = (t) => !t.includes('\n') && t.length <= 40 && !/[.!]$/.test(t.trim());
    const setFormat = async (v) => {
      await frame.locator('button[data-name="text-format"][data-group="propertyToolbar"]').click({ timeout: 3000 }).catch(() => {});
      await frame.locator(`button[data-value="${v}"]`).click({ timeout: 3000 }).catch(() => {});
    };

    for (let i = 0; i < paragraphs.length; i++) {
      const sub = isSub(paragraphs[i]);
      if (sub) await setFormat('sectionTitle');
      await page.keyboard.type(paragraphs[i], { delay: rnd(25, 90) });
      if (i === paragraphs.length - 1) break;
      await page.waitForTimeout(rnd(300, 1800));

      if (insertAfter.has(i) && urls.length) {
        await page.keyboard.press('Enter');
        const m = /^data:(image\/\w+);base64,(.+)$/.exec(urls.shift());
        if (m) {
          const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            frame.locator('button[data-name="image"][data-group="documentToolbar"]').click(),
          ]);
          await chooser.setFiles({ name: `image-${i}.jpg`, mimeType: m[1], buffer: Buffer.from(m[2], 'base64') });
          await page.waitForTimeout(3000); // 업로드 완료 대기
          // 업로드 후 "라이브러리" 팝업이 뜰 때가 있다(2026-11-11 aside 실측) — 포커스를 뺏어가 이후 타이핑이
          // 엉뚱한 곳에 들어갈 수 있어 뜨면 닫는다(없으면 무시).
          await frame.getByRole('button', { name: '팝업 닫기' }).click({ timeout: 2000 }).catch(() => {});
          // 팝업을 닫으면 에디터 포커스가 사라져 이후 타이핑이 유실된다(2026-11-19 QA 실측) -> 이미지 뒤 본문으로 포커스 복구
          await frame.locator('[data-a11y-title="본문"] .se-text-paragraph').last().click();
        }
      }
      await page.keyboard.press('Enter');
      if (sub) await setFormat('text');
      await page.keyboard.press('Enter');
    }

    // Plan FR 품질 게이트와 별개로, 타이핑 자체가 중간에 깨지는지 발행 직전에 확인한다.
    // (2026-11-11 aside 실측: 이미지 삽입 직후 팝업 처리 중 포커스 유실로 문단이 조용히 누락된 사례 발견)
    // 문단이 실제로 에디터에 들어갔는지 각 문단 앞부분으로 검증하고, 빠진 게 있으면 발행 없이 바로 실패 처리한다.
    // 이미지가 끼면 "본문" 컴포넌트가 여러 개로 갈라지므로 전체 텍스트를 이어 붙여 검사한다.
    const typedText = (await frame.locator('[data-a11y-title="본문"], [data-a11y-title="소제목"]').allInnerTexts()).join('\n');
    const missing = paragraphs.filter((p) => !typedText.includes(p.slice(0, 15)));
    if (missing.length) {
      throw new Error(`본문 타이핑 검증 실패: ${missing.length}개 문단이 에디터에 반영되지 않음(포커스 유실 의심) [idx=${missing.map((p) => paragraphs.indexOf(p))}/${paragraphs.length} 이미지삽입위치=${[...insertAfter]}]`);
    }

    await frame.locator('button[data-click-area="tpb.publish"]').click();
    // 카테고리(2026-11-28 DOM 확인: 패널 카테고리 버튼 -> label[for$="_이름"] 라디오). n8n이 정한 category 사용, 실패해도 발행은 진행.
    const cat = category || 'AI 툴 소개';
    await frame.locator('[class*="option_category"] button').first().click({ timeout: 3000 }).catch(() => {});
    await frame.locator(`label[for$="_${cat}"]`).click({ timeout: 3000 }).catch(() => {});
    // 카테고리 목록이 열린 채 남으면 아래 공개설정·예약 클릭을 가로막는다(2026-11-30 실측) -> 열려 있으면 토글로 닫는다.
    // (태그 입력 Enter가 우연히 닫아주던 것 — 태그 없을 때 대비) 패널 제목 클릭으로 바깥 클릭 처리.
    await frame.getByRole('heading', { name: '공개 설정' }).click({ timeout: 2000 }).catch(() => {});
    // 태그: 발행 패널의 태그 입력(2026-11-28 DOM 확인) — 태그마다 Enter. 실패해도 발행은 진행.
    for (const t of (Array.isArray(tags) ? tags : []).slice(0, 10)) {
      await frame.locator('input[placeholder^="태그 입력"]').fill(String(t)).catch(() => {});
      await page.keyboard.press('Enter');
    }
    // 테스트용: visibility === 'private'이면 비공개로 발행(기본은 패널 기본값=전체공개)
    if (visibility === 'private') await frame.locator('label[for="open_private"]').click();
    // 예약발행(2026-11-30 DOM 확인): "발행 시간" 라디오 "예약" -> readonly 날짜 input(jQuery UI datepicker) + 시 select + 분 select(10분 단위).
    // scheduledAt: KST 'YYYY-MM-DDTHH:mm' (분은 10분 단위로 내림). 네이버 서버가 해당 시각에 게시 -> PC 꺼져도 됨.
    if (scheduledAt) {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(scheduledAt);
      if (!m) throw new Error(`scheduledAt 형식 오류(YYYY-MM-DDTHH:mm): ${scheduledAt}`);
      const [, Y, M, D, hh, mm] = m;
      await frame.locator('label[for="radio_time2"]').click({ timeout: 5000 });
      await frame.locator('input[class*="input_date"]').click();
      const dp = frame.locator('.ui-datepicker');
      const want = Number(Y) * 12 + Number(M) - 1;
      for (let i = 0; i < 6; i++) { // 표시 월(예: "2026년 12월")을 목표 월까지 이동
        const t = /(\d{4})\D+(\d{1,2})/.exec(await dp.locator('.ui-datepicker-title').textContent());
        const cur = Number(t[1]) * 12 + Number(t[2]) - 1;
        if (cur === want) break;
        await dp.locator(cur < want ? '.ui-datepicker-next' : '.ui-datepicker-prev').click();
      }
      await dp.locator('td:not(.ui-state-disabled) button', { hasText: new RegExp(`^${Number(D)}$`) }).first().click({ timeout: 5000 });
      await frame.locator('select[class*="hour_option"]').selectOption(hh);
      await frame.locator('select[class*="minute_option"]').selectOption(String(Math.floor(Number(mm) / 10) * 10).padStart(2, '0'));
      const got = `${(await frame.locator('input[class*="input_date"]').inputValue()).replace(/\. /g, '-')}`;
      if (got !== `${Y}-${M}-${D}`) throw new Error(`예약 날짜 설정 검증 실패: want=${Y}-${M}-${D} got=${got}`);
    }
    await frame.locator('button[data-testid="seOnePublishBtn"]').click();
    // 발행 성공 = 글 보기 URL(logNo)로 이동. 안 되면 실패로 처리(발행 안 된 글을 성공 기록하지 않기 위함).
    if (scheduledAt) {
      // 예약발행은 글 URL(logNo) 대신 블로그 홈으로 이동한다(2026-11-30 실측). 에디터(postwrite)를 벗어나면 예약 접수로 본다.
      await page.waitForURL((u) => !/postwrite/.test(u.href), { timeout: 30000 });
      // 이동 직후 브라우저를 닫으면 예약이 서버에 반영되지 않는 경우가 있다(2026-11-30 실측: 즉시 종료 시 누락, 2.5초 대기 시 등록) -> 잠시 대기 후 종료
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(4000);
      res.status(200).json({ ok: true, scheduled: scheduledAt, url: page.url() });
      return;
    }
    await page.waitForURL(/logNo=|\/\d{6,}/, { timeout: 30000 });
    res.status(200).json({ ok: true, url: page.url() });
  } catch (err) {
    res.status(500).json({ error: String((err && err.message) || err) });
  } finally {
    await browser.close();
  }
};
