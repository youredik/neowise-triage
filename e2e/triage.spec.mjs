// e2e: проверяем то, чего не видят тесты API, — что именно оказывается на экране
// после успеха и после сбоя, и что старый черновик не остаётся.
import { test, expect } from "@playwright/test";

async function submit(page, text) {
  await page.fill("#message", text);
  await page.click("button[type=submit]");
}

test("успех: показывает тему по-русски и черновик", async ({ page }) => {
  await page.goto("/");
  await submit(page, "Доставка задерживается, когда привезут заказ?");
  await expect(page.locator("#ready")).toBeVisible();
  await expect(page.locator("#topic")).toHaveText("Доставка (delivery)");
  await expect(page.locator("#ready")).toHaveAttribute("data-status", "ready");
  await expect(page.locator("#draft")).not.toBeEmpty();
  await expect(page.locator("#manual")).toBeHidden();
});

test("сбой очищает предыдущий черновик", async ({ page }) => {
  await page.goto("/");
  await submit(page, "Цена и стоимость доставки?");
  await expect(page.locator("#draft")).not.toBeEmpty();

  // Сбой модели: на экране не должно остаться ни старого черновика, ни темы.
  await submit(page, "[timeout]");
  await expect(page.locator("#manual")).toBeVisible();
  await expect(page.locator("#manual")).toHaveAttribute("data-status", "manual_review");
  await expect(page.locator("#ready")).toBeHidden();
  await expect(page.locator("#draft")).toHaveText("");
  await expect(page.locator("#topic")).toHaveText("");
});

test("не-JSON ответ модели и ошибка провайдера — ручной разбор", async ({ page }) => {
  await page.goto("/");
  for (const marker of ["[bad-json]", "[error]", "[bad-topic]", "[empty-draft]"]) {
    await submit(page, marker);
    await expect(page.locator("#manual"), marker).toBeVisible();
    await expect(page.locator("#draft"), marker).toHaveText("");
  }
});

test("пустой ввод отсекается и показывает подсказку", async ({ page }) => {
  await page.goto("/");
  await submit(page, "   ");
  await expect(page.locator("#invalid")).toBeVisible();
  await expect(page.locator("#ready")).toBeHidden();
});

test("после серии сбоев следующий успех снова показывает результат", async ({ page }) => {
  await page.goto("/");
  await submit(page, "[error]");
  await expect(page.locator("#manual")).toBeVisible();
  await submit(page, "Вопрос по доставке");
  await expect(page.locator("#ready")).toBeVisible();
  await expect(page.locator("#topic")).toHaveText("Доставка (delivery)");
  await expect(page.locator("#ready")).toHaveAttribute("data-status", "ready");
});

test("нет промежуточного рендера старого черновика при сбое", async ({ page }) => {
  await page.goto("/");
  await submit(page, "Доставка: где заказ?");
  await expect(page.locator("#draft")).not.toBeEmpty();

  // Наблюдаем за текстом: как только он станет пустым, он не должен снова
  // заполниться старым значением — это была бы гонка отрисовки.
  await page.evaluate(() => {
    window.__samples = [];
    const el = document.querySelector("#draft");
    const observer = new MutationObserver(() => window.__samples.push(el.textContent));
    observer.observe(el, { childList: true, characterData: true, subtree: true });
  });

  await submit(page, "[timeout]");
  await expect(page.locator("#manual")).toBeVisible();

  const samples = await page.evaluate(() => window.__samples);
  assertNoStaleResurrection(samples, "Спасибо за обращение");
});

function assertNoStaleResurrection(samples, staleFragment) {
  const clearedIndex = samples.findIndex((s) => s.trim() === "");
  if (clearedIndex === -1) return; // очистка произошла одним обновлением — ок
  const after = samples.slice(clearedIndex);
  const resurrected = after.some((s) => s.includes(staleFragment));
  expect(resurrected, `старый черновик вернулся после очистки: ${JSON.stringify(after.slice(0, 5))}`).toBe(false);
}
