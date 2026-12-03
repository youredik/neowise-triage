// Исполнимые тесты контракта POST /api/triage.
// Запуск: npm test  (или node --test)
// Каждый сценарий поднимает сервер на свободном порту и дергает реальный HTTP —
// так проверяется всё вместе: валидация, таймаут 300 мс и разбор ответа модели.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createTriageServer } from "./server.mjs";

let server;
let base;

before(async () => {
  server = createTriageServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function post(body, { raw = false } = {}) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("пустой текст — 400 invalid_input", async () => {
  const r = await post({ text: "   " });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { status: "invalid_input" });
});

test("нет поля text и нестрока — 400 invalid_input", async () => {
  assert.equal((await post({})).body.status, "invalid_input");
  assert.equal((await post({ text: 42 })).body.status, "invalid_input");
});

test("битый JSON — 400 invalid_input", async () => {
  const r = await post("{не json", { raw: true });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { status: "invalid_input" });
});

test("корректный ответ модели — ready с темой и черновиком", async () => {
  const r = await post({ text: "Когда привезут заказ? Доставка задерживается" });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "ready");
  assert.equal(r.body.topic, "delivery");
  assert.ok(r.body.draft.trim().length > 0);
});

test("таймаут модели (>300 мс) — manual_review и пустые поля", async () => {
  const started = Date.now();
  const r = await post({ text: "Заявка [timeout]" });
  const elapsed = Date.now() - started;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: "manual_review", topic: null, draft: null });
  // Имитатор спит 1200 мс. Если бы таймаута не было, ответ пришёл бы позже 1100.
  assert.ok(elapsed >= 250, `слишком быстро: ${elapsed} мс — таймаут не сработал?`);
  assert.ok(elapsed < 1000, `ответ должен прийти по таймауту, а не ждать модель: ${elapsed} мс`);
});

test("слишком длинный текст — 400 invalid_input", async () => {
  const r = await post({ text: "а".repeat(4001) });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { status: "invalid_input" });
});

test("статика отдаётся с правильными типами", async () => {
  for (const [path, type] of [
    ["/ui-state.mjs", /javascript/],
    ["/app.js", /javascript/],
    ["/styles.css", /text\/css/],
    ["/", /text\/html/],
  ]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get("content-type") || "", type, path);
    await r.text();
  }
});

test("страница отдаётся с защитными заголовками и без инлайновых скриптов", async () => {
  const r = await fetch(`${base}/`);
  assert.match(r.headers.get("content-security-policy") || "", /default-src 'self'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const html = await r.text();
  assert.doesNotMatch(html, /<script(?![^>]*src=)/i, "инлайновый скрипт ломает CSP");
});

test("GET на /api/triage — 405 и Allow: POST", async () => {
  const r = await fetch(`${base}/api/triage`);
  assert.equal(r.status, 405);
  assert.equal(r.headers.get("allow"), "POST");
});

test("валидный JSON принимается с любым Content-Type (совместимость с curl -d)", async () => {
  const r = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: JSON.stringify({ text: "доставка заказа" }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "ready");
});

test("не-JSON тело — 400 invalid_input, независимо от заголовка", async () => {
  const r = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "<html>ошибка</html>",
  });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { status: "invalid_input" });
});

test("ошибка провайдера — manual_review", async () => {
  const r = await post({ text: "Заявка [error]" });
  assert.deepEqual(r.body, { status: "manual_review", topic: null, draft: null });
});

test("не JSON от модели — manual_review", async () => {
  const r = await post({ text: "Заявка [bad-json]" });
  assert.deepEqual(r.body, { status: "manual_review", topic: null, draft: null });
});

test("тема вне справочника — manual_review", async () => {
  const r = await post({ text: "Заявка [bad-topic]" });
  assert.deepEqual(r.body, { status: "manual_review", topic: null, draft: null });
});

test("черновик из пробелов — manual_review", async () => {
  const r = await post({ text: "Заявка [empty-draft]" });
  assert.deepEqual(r.body, { status: "manual_review", topic: null, draft: null });
});

test("конкурентные запросы не мешают друг другу", async () => {
  // Двадцать параллельных разборов: сервер обязан ответить на каждый и не
  // упасть на общем состоянии. Модель-имитатор не имеет состояния, но маршрут,
  // тело запроса и таймауты — общие, и гонка здесь была бы видна.
  const texts = Array.from({ length: 20 }, (_, i) =>
    i % 3 === 0 ? `Доставка ${i}` : i % 3 === 1 ? `Цена ${i}` : `Вопрос ${i}`,
  );
  const results = await Promise.all(texts.map((text) => post({ text })));
  assert.equal(results.length, 20);
  for (const [i, r] of results.entries()) {
    assert.equal(r.status, 200, `запрос ${i}`);
    assert.equal(r.body.status, "ready", `запрос ${i}`);
  }
  const topics = results.map((r) => r.body.topic);
  assert.ok(topics.includes("delivery") && topics.includes("pricing") && topics.includes("other"));
});

test("таймаут одного запроса не портит соседний быстрый", async () => {
  const [slow, fast] = await Promise.all([
    post({ text: "[timeout]" }),
    post({ text: "Доставка задерживается" }),
  ]);
  assert.deepEqual(slow.body, { status: "manual_review", topic: null, draft: null });
  assert.equal(fast.body.status, "ready");
  assert.equal(fast.body.topic, "delivery");
});
