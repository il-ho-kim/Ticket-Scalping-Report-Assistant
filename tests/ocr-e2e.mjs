// 캡처 글자 인식 e2e: 실제 브라우저(Chromium)에서 index.html을 열고 합성 캡처를 올린 뒤
// [캡처에서 자동으로 읽기]를 눌러 채워진 입력칸을 기대값(tests/fixtures/templates/*.expected.json)과 비교한다.
// Tesseract 라이브러리·글자 데이터는 CDN 대신 node_modules에서 받는다 (외부 요청은 모두 막는다).
// 실행: npm run test:e2e   (먼저 npm install)
import { chromium } from "playwright";
import http from "node:http";
import { readFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "tests/fixtures");
const outDir = join(root, "tests/output");
mkdirSync(outDir, { recursive: true });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2",
  ".wasm": "application/wasm", ".gz": "application/gzip", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };

// /api/kopis: 실제 서버 함수(api/kopis.js)를 쓰되, KOPIS 대신 tests/fixtures/kopis/*.xml 가짜 응답을 돌려준다
const require = createRequire(import.meta.url);
const { createHandler } = require("../api/kopis.js");
const kopisHandler = createHandler({
  getKey: () => "E2E",
  fetch: async (url) => {
    const u = new URL(url);
    let name = null;
    // 가상 아티스트 '하늘빛'의 2026년 공연: 2월(지난 공연), 11월 서울, 12월 부산 — 연도 검색은 1년을 한 번에 조회한다
    if (u.pathname.endsWith("/pblprfr")) name = /BLUE|하늘빛|HANEULBIT/i.test(u.searchParams.get("shprfnm") || "") ? "list-haneulbit-2026.xml" : null;
    else name = `detail-${u.pathname.split("/").pop()}.xml`;
    const f = name && join(fixtures, "kopis", name);
    return { ok: true, status: 200, text: async () => (f && existsSync(f) ? readFileSync(f, "utf8") : "<dbs></dbs>") };
  }
});

// /api/listing: 실제 서버 함수(api/listing.js)를 쓰되, 티켓베이 대신 tests/fixtures/ticketbay/ 가상 응답을 돌려준다
const listingHandler = require("../api/listing.js").createHandler({
  delayMs: 0,
  fetch: async (url) => {
    const u = new URL(url), tb = (f) => join(fixtures, "ticketbay", f);
    let f = null;
    if (u.pathname === "/search") f = /BLUE|하늘빛/.test(u.searchParams.get("keyword") || "") ? "search-blue-hour.html" : "search-empty.html";
    else if (u.pathname === "/product/990001/list/1") f = "category-990001.html";
    else if (u.pathname === "/ticketbayApi/product/v1/public/products") f = "products.json";
    else if (u.pathname.startsWith("/product/view/")) f = `view-${u.pathname.split("/").pop()}.html`;
    if (!f || !existsSync(tb(f))) return { ok: false, status: 404, text: async () => readFileSync(tb("not-found.html"), "utf8") };
    return { ok: true, status: 200, text: async () => readFileSync(tb(f), "utf8") };
  }
});

// ---------- 정적 서버 ----------
const server = http.createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path === "/api/kopis") return kopisHandler(req, res);
  if (path === "/api/listing") return listingHandler(req, res);
  // 언어 데이터는 언어별 패키지에 나뉘어 있어 한 경로로 모아 준다: /__lang/kor.traineddata.gz
  const lang = /^\/__lang\/(\w+)\.traineddata\.gz$/.exec(path);
  const file = lang
    ? join(root, "node_modules/@tesseract.js-data", lang[1], "4.0.0_best_int", `${lang[1]}.traineddata.gz`)
    : join(root, path === "/" ? "index.html" : path);
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const OCR_CONFIG = {
  scriptUrl: `${base}/node_modules/tesseract.js/dist/tesseract.min.js`,
  workerPath: `${base}/node_modules/tesseract.js/dist/worker.min.js`,
  corePath: `${base}/node_modules/tesseract.js-core`,
  langPath: `${base}/__lang`,
  ...(process.env.OCR_PRE ? JSON.parse(process.env.OCR_PRE) : {})   // 전처리 설정을 바꿔 비교할 때: OCR_PRE='{"gamma":2}'
};

// ---------- 테스트 케이스 ----------
const names = readdirSync(join(fixtures, "templates")).filter((f) => f.endsWith(".expected.json")).map((f) => f.replace(".expected.json", ""));
const expected = Object.fromEntries(names.map((n) => [n, JSON.parse(readFileSync(join(fixtures, "templates", `${n}.expected.json`), "utf8"))]));
const cases = [];
for (const n of names) {
  cases.push({ name: n, files: [`${n}.png`], exp: expected[n], gate: true });
  cases.push({ name: `${n} (저화질)`, files: [`${n}.lowq.jpg`], exp: expected[n], gate: false });
}
// 게시글 + 예매내역 두 장: 게시글 값이 먼저, 게시글에서 못 읽은 항목은 예매내역에서 채운다
cases.push({ name: "bunjang + nol_booking (2장)", files: ["bunjang.png", "nol_booking.png"], exp: expected.bunjang, gate: true, flow: true });

function check(actual, want) {
  if (want && typeof want === "object") return actual.includes(want.includes);
  return actual === want;
}

const browser = await chromium.launch();
const context = await browser.newContext({ timezoneId: "Asia/Seoul", locale: "ko-KR", viewport: { width: 420, height: 900 } });
const external = new Set();
await context.route("**/*", (route) => {
  const u = route.request().url();
  if (u.startsWith(base) || u.startsWith("blob:") || u.startsWith("data:")) return route.continue();
  external.add(u);
  return route.abort();
});
await context.addInitScript((cfg) => { window.TICKET_OCR_CONFIG = cfg; }, OCR_CONFIG);
// 공식 신고 화면 대신 쓰는 가짜 양식 (실제 화면의 칸 이름만 본뜸). 나중에 등록한 경로가 먼저 적용된다.
const radios = (name, values) => values.map((v) => `<label><input type="radio" name="${name}" value="${v}">${v}</label>`).join("");
const FAKE_OFFICIAL = `<!doctype html><meta charset="utf-8"><form id="accusationForm">
${radios("SHOW_TYPE", ["S", "F", "M", "C", "E"])}<input name="TITLE"><input type="datetime-local" name="SHOW_DT"><input name="PAYMENT_ORG">
${radios("PAY_SITE_TYPE_CD", ["J", "B", "D", "T", "S", "P"])}<input name="PAYMENT_USE"><input name="INVALID_SEL_CNT">
<input type="datetime-local" name="INVALID_SEL_DT"><input name="SEAT_NUMBER">${radios("TICKET_SITE_CD", ["01", "02", "03", "04", "05", "06"])}
<input name="ticketSiteText">${radios("INVALID_INFO_CD", ["01", "02"])}<input name="invalidInfoCd02_item">
${radios("SEL_INFO_TYPE_CD", ["01", "04"])}<input name="selInfoTypeCd04_item"><textarea name="CONTENTS"></textarea></form>`;
await context.route("https://ent.kocca.kr/**", (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FAKE_OFFICIAL }));

let gateFailures = 0;
const summary = [];
for (const c of cases) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 글자 인식 정확도만 재려고 이어지는 자동 단계(판매글·공식 정보로 채우기)는 끈다
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, body: "" }));
  await page.goto(base + "/index.html");
  // 1 → 2(공연) → 3 → 4단계
  await page.click("#primaryBtn");
  await page.click("#optConcert");
  await page.click("#primaryBtn");
  await page.click("#primaryBtn");

  // 캡처 업로드: 캡처 시각(lastModified)을 기대값의 capturedAt으로 맞춘다
  const payload = c.files.map((f) => ({ name: f, type: f.endsWith(".png") ? "image/png" : "image/jpeg",
    b64: readFileSync(join(fixtures, "captures", f)).toString("base64") }));
  await page.evaluate(({ payload, capturedAt }) => {
    const dt = new DataTransfer();
    for (const p of payload) {
      const bytes = Uint8Array.from(atob(p.b64), (ch) => ch.charCodeAt(0));
      dt.items.add(new File([bytes], p.name, { type: p.type, lastModified: new Date(capturedAt).getTime() }));
    }
    const input = document.getElementById("fileInput");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { payload, capturedAt: c.exp.capturedAt });
  await page.waitForFunction((n) => document.querySelectorAll("#thumbs .thumb").length === n, c.files.length);
  await page.waitForFunction(() => !document.getElementById("extractBtn").disabled);
  const routeName = await page.textContent("#routeName");
  const t0 = Date.now();
  await page.click("#extractBtn");
  await page.waitForFunction(() => /채웠어요|찾지 못했어요|불러오지 못했어요/.test(document.getElementById("extractStatus").textContent), null, { timeout: 180000 });
  const ms = Date.now() - t0;
  const status = await page.textContent("#extractStatus");

  const got = await page.evaluate(() => {
    const v = (id) => document.getElementById(id).value;
    const chip = (sel, key) => { const el = document.querySelector(sel + " .chip.picked"); return el ? el.dataset[key] : ""; };
    const out = {};
    for (const id of ["titleInput", "showDateInput", "postDateInput", "venueInput", "seatInput", "officialPriceInput", "saleInput", "sellerInput", "urlInput"]) out[id] = v(id);
    out.platform = chip("#platformChips", "platform");
    out.vendor = chip("#vendorChips", "vendor");
    out.flags = Array.from(document.querySelectorAll(".field-flag")).map((f) => f.textContent).filter(Boolean);
    out.bodyText = document.body.innerText;
    return out;
  });

  const rows = Object.entries(c.exp.fields).map(([k, want]) => ({ k, want, got: got[k], ok: check(got[k], want) }));
  const hit = rows.filter((r) => r.ok).length;
  console.log(`\n■ ${c.name}  [${routeName}]  ${hit}/${rows.length}  (${(ms / 1000).toFixed(1)}s)`);
  console.log(`  상태: ${status}`);
  for (const r of rows) console.log(`  ${r.ok ? "✓" : "✗"} ${r.k.padEnd(19)} ${JSON.stringify(r.got)}${r.ok ? "" : `   ← 기대 ${JSON.stringify(r.want)}`}`);
  const problems = [];
  if (/추정/.test(got.bodyText)) problems.push("화면에 '추정' 문구가 있음");
  if (got.flags.some((f) => f !== "캡처에서 읽음" && !/^캡처한 시각/.test(f))) problems.push("출처 표시가 '캡처에서 읽음'이 아님: " + got.flags.join(","));
  if (errors.length) problems.push("페이지 오류: " + errors.join(" | "));
  problems.forEach((p) => console.log("  ! " + p));
  if (process.env.OCR_DEBUG) {
    const diag = await page.textContent("#diagText");
    console.log("  --- 읽은 글자 ---\n" + diag.split("[캡처에서 읽은 글자]\n")[1]);
  }
  if (c.gate && problems.length) gateFailures++;
  summary.push({ name: c.name, hit, total: rows.length, gate: c.gate });

  if (c.files[0] === "bunjang.png" && c.files.length === 1) await page.screenshot({ path: join(outDir, "step4-bunjang.png"), fullPage: true });

  if (c.flow) {
    // 이후 단계가 그대로 동작하는지: 공연 유형을 고르고 URL·판매자(비어 있으면)를 직접 넣고 5단계(초안) → 6단계(북마크릿)
    await page.click('[data-showtype="S"]');
    await page.fill("#urlInput", "https://example.com/post/123");
    if (!(await page.inputValue("#sellerInput"))) await page.fill("#sellerInput", "@sample_seller");
    if (!(await page.inputValue("#postDateInput"))) await page.fill("#postDateInput", "2026-10-08T12:00");
    await page.click("#primaryBtn");
    const draft = await page.inputValue("#draftText");
    await page.click("#primaryBtn");
    const href = await page.getAttribute("#bookmarkletLink", "href");
    const mapRows = await page.$$eval("#mapCard .map-row", (rows) => rows.length);
    // 북마크릿은 신고 내용을 담지 않는다 (신고 내용은 [신고 내용 복사하기]로 붙여넣는다)
    const okFlow = draft.includes("고척스카이돔") && draft.includes("https://example.com/post/123") && href.startsWith("javascript:(function")
      && !decodeURIComponent(href).includes("고척스카이돔") && mapRows > 10;
    console.log(`  ${okFlow ? "✓" : "✗"} 5·6단계: 초안 ${draft.length}자, 북마크릿 ${href.length}자, 대응표 ${mapRows}줄`);
    if (!okFlow) gateFailures++;

    // [사이트 열기]로 연 공식 화면에서 북마크를 누르면, 붙여넣기 없이 이 화면에서 신고 내용을 받아 채운다
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#openOfficialBtn")]);
    await popup.waitForLoadState();
    const dialogs = [];
    popup.on("dialog", (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
    await popup.evaluate((code) => { (0, eval)(code); }, decodeURIComponent(href.slice("javascript:".length)));
    await popup.waitForFunction(() => document.querySelector('[name="TITLE"]').value !== "", null, { timeout: 5000 }).catch(() => {});
    await popup.waitForTimeout(300);
    const off = await popup.evaluate(() => {
      const v = (n) => document.querySelector(`[name="${n}"]`).value, c = (n) => (document.querySelector(`[name="${n}"]:checked`) || {}).value || "";
      return { title: v("TITLE"), sale: v("PAYMENT_USE"), url: v("selInfoTypeCd04_item"), seller: v("invalidInfoCd02_item"), contents: v("CONTENTS"),
               showType: c("SHOW_TYPE"), site: c("PAY_SITE_TYPE_CD") };
    });
    const okHandoff = off.title.length > 0 && off.sale === "250000" && off.url === "https://example.com/post/123" && off.seller.length > 0
      && off.contents === draft && off.showType === "S" && off.site === "B"
      && !dialogs.some((m) => /붙여넣어 주세요/.test(m)) && dialogs.some((m) => /채웠어요/.test(m));
    console.log(`  ${okHandoff ? "✓" : "✗"} 사이트 열기 → 북마크: 붙여넣기 없이 채움 (공연명 ${off.title.slice(0, 20)}…, 판매가 ${off.sale}, 유형 ${off.showType}, 경로 ${off.site}) / 알림: ${dialogs.map((m) => m.split("\n")[0]).join(" | ")}`);
    if (!okHandoff) gateFailures++;
    await popup.close();
  }
  await page.close();
}

// 공식 정보(KOPIS) 확인: 캡처 읽기 → 자동으로 찾기(공연일이 있는 해 전체) → 확실한 공연이면 자동으로 고침 → 다른 공연을 고르면 [다른 항목 모두 바꾸기]
async function upload(page, file, capturedAt) {
  const b64 = readFileSync(join(fixtures, "captures", file)).toString("base64");
  await page.evaluate(({ b64, file, capturedAt }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], file, { type: "image/png", lastModified: new Date(capturedAt).getTime() }));
    const input = document.getElementById("fileInput"); input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { b64, file, capturedAt });
  await page.waitForFunction(() => !document.getElementById("extractBtn").disabled);
}
// 버튼 한 번 뒤 자동 단계가 모두 끝날 때까지 (끝나면 남은 필수 항목 안내가 나온다)
const waitAutoDone = (page) => page.waitForFunction(() => /직접 채워 주세요|모두 채웠어요/.test(document.getElementById("extractStatus").textContent), null, { timeout: 180000 });
{
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.click("#primaryBtn"); await page.click("#optConcert"); await page.click("#primaryBtn"); await page.click("#primaryBtn");
  await upload(page, "bunjang.png", "2026-10-08T15:00");
  await page.click("#extractBtn");
  await waitAutoDone(page);
  // 서울·부산 두 후보 중 공연일(11/22)이 기간 안에 드는 서울 공연이 바로 골라지고, 다른 공연명은 자동으로 고쳐진다
  const before = await page.evaluate(() => ({
    status: document.getElementById("kopisStatus").textContent, extract: document.getElementById("extractStatus").textContent,
    cands: document.querySelectorAll("#kopisCandidates .kopis-cand").length,
    picked: (document.querySelector(".kopis-cand.picked") || {}).textContent || "",
    rows: Array.from(document.querySelectorAll(".kopis-row")).map((r) => r.querySelector(".kopis-label").textContent + ":" + (r.querySelector(".kopis-same") ? "같음" : "다름")),
    title: document.getElementById("titleInput").value, flag: document.getElementById("flag-titleInput").textContent,
    showType: (document.querySelector("#showTypeChips .chip.picked") || { dataset: {} }).dataset.showtype
  }));
  await page.screenshot({ path: join(outDir, "kopis-card.png"), fullPage: true });
  // 부산 공연으로 바꿔 고르면(사용자 선택) 사용자가 직접 고치지 않은 칸은 공식 정보로 바로 바뀐다
  await page.click(".kopis-cand:has-text('부산')");
  await page.waitForFunction(() => document.getElementById("venueInput").value === "벡스코 오디토리움", null, { timeout: 15000 });
  const afterAll = await page.evaluate(() => ({
    venue: document.getElementById("venueInput").value, venueFlag: document.getElementById("flag-venueInput").textContent,
    show: document.getElementById("showDateInput").value,
    body: document.body.innerText
  }));
  // 연도 검색이라 그해 공연 3건(2월 지난 공연 포함)이 후보로 나온다
  const ok = before.cands === 3 && /서울/.test(before.picked) && before.rows.every((r) => r.endsWith("같음"))
    && /공식 정보로 1개 항목을 고쳤어요/.test(before.status) && /직접 채워 주세요: 판매자 계정 · 닉네임, 게시글 URL$/.test(before.extract) && before.showType === "S"
    && before.title === "하늘빛 밴드 2026 전국투어 'BLUE HOUR' - 서울" && before.flag === "공식 정보로 고침"
    && afterAll.venue === "벡스코 오디토리움" && afterAll.venueFlag === "공식 정보로 고침" && afterAll.show === "2026-12-13T19:00"
    && !/추정/.test(afterAll.body) && !errors.length;
  console.log(`\n■ 공식 정보 확인  ${ok ? "✓" : "✗"}`);
  console.log(`  자동: ${before.status} / 후보 ${before.cands}개, 고른 것: ${before.picked.slice(0, 40)}`);
  console.log(`  비교: ${before.rows.join(", ")} / 공연명 ${before.title} [${before.flag}]`);
  console.log(`  남은 항목 안내: ${before.extract}`);
  console.log(`  부산을 고른 뒤: 장소 ${afterAll.venue} [${afterAll.venueFlag}], 일시 ${afterAll.show}`);
  if (errors.length) console.log("  ! 페이지 오류: " + errors.join(" | "));
  if (!ok) gateFailures++;
  await page.close();
}

// 버튼 한 번으로 채우기 (티켓베이): 캡처 읽기 → 같은 판매글 자동으로 찾아 주소·판매글 정보 채우기 → 공식 정보 확인
// 그다음 다른 글 주소를 붙여넣으면 '다른 글', 같은 글을 다시 붙여넣으면 '캡처와 대조함'
{
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.click("#primaryBtn"); await page.click("#optConcert"); await page.click("#primaryBtn"); await page.click("#primaryBtn");
  await upload(page, "ticketbay.png", "2026-10-08T15:02");
  await page.click("#extractBtn");
  await waitAutoDone(page);
  const filled = await page.evaluate(() => {
    const v = (id) => document.getElementById(id).value, f = (id) => document.getElementById("flag-" + id).textContent;
    return { url: v("urlInput"), urlFlag: f("urlInput"), title: v("titleInput"), titleFlag: f("titleInput"), show: v("showDateInput"),
      post: v("postDateInput"), postFlag: f("postDateInput"), official: v("officialPriceInput"), sale: v("saleInput"),
      venue: v("venueInput"), venueFlag: f("venueInput"), seat: v("seatInput"), seatFlag: f("seatInput"),
      platform: (document.querySelector("#platformChips .chip.picked") || { dataset: {} }).dataset.platform,
      listing: document.getElementById("listingStatus").textContent, kopis: document.getElementById("kopisStatus").textContent,
      extract: document.getElementById("extractStatus").textContent };
  });
  await page.screenshot({ path: join(outDir, "autofill-ticketbay.png"), fullPage: true });
  // 다른 판매글 주소를 붙여넣으면 '다른 글'과 다른 항목이 나와야 한다
  await page.fill("#urlInput", "https://www.ticketbay.co.kr/product/view/9000000000002");
  await page.waitForSelector("#listingResults .listing-verdict.diff", { timeout: 15000 });
  const pasted = await page.evaluate(() => ({
    verdict: document.querySelector("#listingResults .listing-verdict").textContent,
    reasons: Array.from(document.querySelectorAll("#listingResults .listing-reasons li")).map((x) => x.textContent),
    guide: !document.getElementById("listingGuide").hidden, flag: document.getElementById("flag-urlInput").textContent
  }));
  await page.locator("#listingCard").screenshot({ path: join(outDir, "listing-diff.png") });
  // 같은 글 주소를 다시 붙여넣으면 '같은 글'과 '캡처와 대조함' 표시
  await page.fill("#urlInput", "https://www.ticketbay.co.kr/product/view/9000000000001");
  await page.waitForSelector("#listingResults .listing-verdict.same", { timeout: 15000 });
  const repasted = await page.evaluate(() => document.getElementById("flag-urlInput").textContent);
  const body = await page.evaluate(() => document.body.innerText);
  const ok = filled.url === "https://www.ticketbay.co.kr/product/view/9000000000001" && filled.urlFlag === "캡처와 대조함"
    && filled.title === "하늘빛 밴드 2026 전국투어 'BLUE HOUR' - 서울" && filled.show === "2026-11-22T18:00"
    && filled.post === "2026-10-08T12:02" && filled.postFlag === "판매글에서 확인"
    && filled.official === "154000" && filled.sale === "250000"
    && filled.venue === "고척스카이돔" && filled.venueFlag === "판매글에서 확인"
    && filled.seat === "플로어 R석 A구역 12열 7번" && filled.seatFlag === "판매글에서 확인" && filled.platform === "티켓베이"
    && /직접 채워 주세요: 예매처, 판매자 계정 · 닉네임$/.test(filled.extract)   // 공연 유형은 캡처의 '콘서트'·공식 장르로 고르고, 가상 공연은 공식 예매처가 둘이라 사용자가 고른다. 판매글에는 판매자가 나오지 않는다
    && pasted.verdict === "캡처와 다른 글이에요" && pasted.reasons.some((r) => /판매가가 달라요/.test(r)) && pasted.guide && pasted.flag === ""
    && repasted === "캡처와 대조함" && !/추정/.test(body) && !errors.length;
  console.log(`\n■ 버튼 한 번으로 채우기(티켓베이)  ${ok ? "✓" : "✗"}`);
  console.log(`  주소: ${filled.url} [${filled.urlFlag}] / ${filled.listing}`);
  console.log(`  공연명 ${filled.title} [${filled.titleFlag}] · 일시 ${filled.show} · 게시 ${filled.post} [${filled.postFlag}]`);
  console.log(`  정가 ${filled.official} · 판매가 ${filled.sale} · 장소 ${filled.venue} [${filled.venueFlag}] · 좌석 ${filled.seat} [${filled.seatFlag}] · ${filled.platform}`);
  console.log(`  공식 정보: ${filled.kopis}`);
  console.log(`  남은 항목 안내: ${filled.extract}`);
  console.log(`  다른 글 붙여넣기: ${pasted.verdict} — ${pasted.reasons.join(" / ")} (안내 ${pasted.guide ? "보임" : "숨김"})`);
  console.log(`  같은 글 다시 붙여넣기: [${repasted}]`);
  if (errors.length) console.log("  ! 페이지 오류: " + errors.join(" | "));
  if (!ok) gateFailures++;
  await page.close();
}

// 연도 + 아티스트로 공식 공연 찾기: "2026 하늘빛" → 그해 공연 3건(지난 공연 포함) → 고르면 상세를 받아 비교
{
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.click("#primaryBtn"); await page.click("#optConcert"); await page.click("#primaryBtn"); await page.click("#primaryBtn");
  await page.fill("#kopisQuery", "2026 하늘빛");
  await page.click("#kopisFindBtn");
  await page.waitForFunction(() => document.querySelectorAll("#kopisCandidates .kopis-cand").length === 3, null, { timeout: 15000 });
  const list = await page.evaluate(() => ({ status: document.getElementById("kopisStatus").textContent,
    items: Array.from(document.querySelectorAll("#kopisCandidates .kopis-cand")).map((b) => b.innerText.replace(/\n+/g, " | ")) }));
  await page.click("#kopisCandidates .kopis-cand:nth-child(1)");   // 2월 지난 공연
  await page.waitForSelector("#kopisCompare:not([hidden]) .kopis-row", { timeout: 15000 });
  const feb = await page.evaluate(() => Array.from(document.querySelectorAll(".kopis-row")).map((r) => r.querySelector(".kopis-label").textContent));
  // 공연 일시를 넣고 다시 찾으면, 그날이 기간에 드는 서울 공연이 맨 위에 '공연일과 맞음'으로 나오고 바로 골라진다
  await page.fill("#showDateInput", "2026-11-22T18:00");
  await page.click("#kopisFindBtn");
  await page.waitForSelector("#kopisCompare:not([hidden]) .kopis-row", { timeout: 15000 });
  const withDate = await page.evaluate(() => ({ first: document.querySelector("#kopisCandidates .kopis-cand").innerText.replace(/\n+/g, " | "),
    picked: (document.querySelector(".kopis-cand.picked") || {}).innerText || "" }));
  await page.locator("#kopisCard").screenshot({ path: join(outDir, "kopis-year-search.png") });
  const ok = /2026년 공연 3개를 찾았어요/.test(list.status) && /SPRING/.test(list.items[0]) && /2026-02-14/.test(list.items[0])
    && /서울/.test(list.items[1]) && /부산/.test(list.items[2]) && feb.includes("정가")
    && /서울/.test(withDate.first) && /공연일과 맞음/.test(withDate.first) && /서울/.test(withDate.picked) && !errors.length;
  console.log(`\n■ 연도 + 아티스트로 공식 공연 찾기  ${ok ? "✓" : "✗"}`);
  console.log(`  ${list.status}`);
  list.items.forEach((t) => console.log("   · " + t));
  console.log(`  공연일 넣고 다시 찾기: 맨 위 ${withDate.first.slice(0, 60)} / 고른 공연 ${withDate.picked.slice(0, 30)}`);
  if (errors.length) console.log("  ! 페이지 오류: " + errors.join(" | "));
  if (!ok) gateFailures++;
  await page.close();
}

// 붙여넣기만 한 경우(캡처 없음): 내장 파서 경로, 출처 표시는 '글에서 읽음'
{
  const page = await context.newPage();
  await page.goto(base + "/index.html");
  await page.click("#primaryBtn"); await page.click("#optConcert"); await page.click("#primaryBtn"); await page.click("#primaryBtn");
  await page.fill("#pasteText", "뮤지컬 <별의 정원> 양도\n공연일시: 2026.12.05(토) 14:00\n공연장소: 블루스퀘어 마스터카드홀\n정가 170,000원 / 판매가 300,000원\n중고나라에 올렸어요");
  await page.click("#extractBtn");
  const status = await page.textContent("#extractStatus");
  const flags = await page.$$eval(".field-flag", (els) => els.map((e) => e.textContent).filter(Boolean));
  const body = await page.evaluate(() => document.body.innerText);
  const ok = /찾았어요/.test(status) && flags.length >= 5 && flags.every((f) => f === "글에서 읽음") && !/추정/.test(body);
  console.log(`\n■ 붙여넣기만  ${ok ? "✓" : "✗"}  상태: ${status} / 표시: ${[...new Set(flags)].join(",")} (${flags.length}개)`);
  if (!ok) gateFailures++;
  await page.close();
}

await browser.close();
server.close();

console.log("\n===== 요약 =====");
for (const s of summary) console.log(`${s.gate ? "기준" : "기록"}  ${String(s.hit).padStart(2)}/${s.total}  ${s.name}`);
// 합격 기준: 원본 화질 캡처의 항목 일치율 90% 이상. 저화질은 기록만 한다.
const rate = (list) => { const h = list.reduce((a, s) => a + s.hit, 0), t = list.reduce((a, s) => a + s.total, 0); return [h, t, h / t]; };
const [gh, gt, gr] = rate(summary.filter((s) => s.gate));
const [lh, lt, lr] = rate(summary.filter((s) => !s.gate));
console.log(`\n원본 화질 일치율 ${gh}/${gt} (${(gr * 100).toFixed(1)}%) · 저화질 ${lh}/${lt} (${(lr * 100).toFixed(1)}%)`);
if (gr < 0.9) { console.log("원본 화질 일치율이 기준(90%)보다 낮아요"); gateFailures++; }
if (external.size) console.log("막은 외부 요청:", [...external].join(", "));
if (gateFailures) { console.log(`\n실패 ${gateFailures}건`); process.exit(1); }
console.log("통과");
