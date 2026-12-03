// Тесты логики экрана без браузера: именно здесь живёт требование
// «при сбое очистить предыдущий черновик». Без них очистку проверить нечем:
// глазами она видна только после реального сбоя.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveView, TOPIC_LABELS } from "./ui-state.mjs";

test("готовый ответ показывает тему по-русски и черновик", () => {
  const v = resolveView(200, { status: "ready", topic: "delivery", draft: "  Ответ клиенту.  " });
  assert.equal(v.state, "ready");
  assert.equal(v.topic, `${TOPIC_LABELS.delivery} (delivery)`);
  assert.equal(v.draft, "Ответ клиенту.");
});

test("manual_review очищает черновик и тему", () => {
  const v = resolveView(200, { status: "manual_review", topic: null, draft: null });
  assert.equal(v.state, "manual");
  assert.equal(v.draft, "");
  assert.equal(v.topic, "");
  assert.match(v.reason, /ручн|пригодного/i);
});

test("ready с пустым черновиком не считается успехом и очищает поля", () => {
  const v = resolveView(200, { status: "ready", topic: "pricing", draft: "   " });
  assert.equal(v.state, "manual");
  assert.equal(v.draft, "");
});

test("ready с темой вне справочника — manual", () => {
  const v = resolveView(200, { status: "ready", topic: "refund", draft: "текст" });
  assert.equal(v.state, "manual");
  assert.equal(v.draft, "");
});

test("400 и invalid_input — состояние invalid с очисткой", () => {
  for (const v of [resolveView(400, { status: "invalid_input" }), resolveView(200, { status: "invalid_input" })]) {
    assert.equal(v.state, "invalid");
    assert.equal(v.draft, "");
  }
});

test("непонятный ответ (null, строка, 500) — manual, а не падение", () => {
  for (const v of [resolveView(200, null), resolveView(200, "мусор"), resolveView(500, { status: "server_error" })]) {
    assert.equal(v.state, "manual");
    assert.equal(v.draft, "");
  }
});
