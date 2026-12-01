// @sparticuz/chromium은 require 시점에 AWS_EXECUTION_ENV로 AL2/AL2023 라이브러리(libnss3 등) 경로를 정한다.
// Vercel에서 값이 20.x/22.x가 아니면 libnss3 누락으로 기동 실패하므로 require 전에 고정한다(package.json engines=22.x와 맞춤).
process.env.AWS_EXECUTION_ENV = 'AWS_Lambda_nodejs22.x';
const { chromium: playwrightChromium } = require('playwright-core');

// ponytail: @sparticuz/chromium 버전은 Chromium 릴리스에 맞춰 자주 올라간다.
// playwright-core 버전과 호환 안 되면 launch()가 바로 실패하니, 배포 전 한 번 확인할 것.
async function launchBrowser() {
  // 로컬 실행(LOCAL_CHROME=1): 설치된 Chrome 사용. 네이버가 서버 IP를 막아 고정 IP 환경에서 돌린다.
  if (process.env.LOCAL_CHROME) {
    // 헤드리스 흔적 제거: UA의 'HeadlessChrome'과 navigator.webdriver=true는 봇 신호.
  // ponytail: UA 버전은 고정 문자열 — 설치된 Chrome과 크게 어긋나면 갱신(launch 후 navigator.userAgent로 확인).
  return playwrightChromium.launch({
    channel: 'chrome',
    headless: process.env.LOCAL_HEADFUL ? false : true,
    args: ['--disable-blink-features=AutomationControlled', '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'],
  });
  }
  const chromium = require('@sparticuz/chromium');
  const executablePath = await chromium.executablePath();
  return playwrightChromium.launch({
    args: chromium.args,
    executablePath,
    headless: true,
  });
}

// 로그인: NAVER_COOKIES(사람이 로컬에서 로그인해 저장한 쿠키 JSON 배열)가 있으면 재사용, 없으면 ID/PW 로그인.
// 서버 IP에서는 캡차/기기인증으로 ID/PW 로그인이 막혀 쿠키 재사용이 기본 경로.
async function naverLogin(page) {
  const { NAVER_ID, NAVER_PW, NAVER_COOKIES } = process.env;
  if (NAVER_COOKIES) {
    await page.context().addCookies(JSON.parse(NAVER_COOKIES));
    // myInfoV2는 로그인 상태여도 비밀번호 재확인으로 nidlogin 리다이렉트되므로 블로그 글쓰기로 확인
    await page.goto(`https://blog.naver.com/${process.env.NAVER_BLOG_ID}?Redirect=Write`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } else {
    await page.goto('https://nid.naver.com/nidlogin.login');
    await page.fill('#id', NAVER_ID);
    await page.fill('#pw', NAVER_PW);
    await page.press('#pw', 'Enter');
  }
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  if (page.url().includes('nidlogin')) {
    // 원인 진단용: 현재 URL/제목/본문 앞부분(쿠키 값은 포함하지 않음)
    const text = await page.locator('body').innerText().catch(() => '');
    throw new Error(`LOGIN_FAIL: 로그인 실패(캡차/2FA 또는 쿠키 만료) — 사람 개입 필요 [url=${page.url()} title=${await page.title()} cookies=${NAVER_COOKIES ? 'yes' : 'no'} text=${text.replace(/\s+/g, ' ').slice(0, 200)}]`);
  }
}

function checkSecret(req, res) {
  if (!process.env.API_SECRET || req.headers['x-api-secret'] !== process.env.API_SECRET) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return false;
  }
  return true;
}

module.exports = { launchBrowser, naverLogin, checkSecret };
