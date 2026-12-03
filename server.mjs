import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

// ── Константы контракта ─────────────────────────────────────────────────────
const MODEL_TIMEOUT_MS = 300;     // по условию: менеджер не ждёт модель дольше 300 мс
const MAX_TEXT_LENGTH = 4000;     // заявка — сообщение клиента, а не документ
const MAX_BODY_BYTES = MAX_TEXT_LENGTH * 4 + 1024;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);

// ── Статика: только перечисленные файлы, никакого обхода путей ──────────────
const STATIC = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/app.js", { file: "app.js", type: "text/javascript; charset=utf-8" }],
  ["/ui-state.mjs", { file: "ui-state.mjs", type: "text/javascript; charset=utf-8" }],
  ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
]);

const staticFiles = new Map();
for (const [route, meta] of STATIC) {
  staticFiles.set(route, { body: await readFile(new URL(`./${meta.file}`, import.meta.url)), type: meta.type });
}

// Заголовки безопасности: страница не должна тянуть сторонние скрипты и стили.
const PAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
};

function log(event) {
  // Структурный лог без зависимостей: по нему считается доля manual_review,
  // то есть метрика пользы, а не «кажется, стало лучше».
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
}

function json(response, status, body, extraHeaders = {}) {
  if (response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

function manualReview(response, reason) {
  return json(response, 200, { status: "manual_review", topic: null, draft: null }, { "X-Triage-Reason": reason });
}

async function readJson(request) {
  // Content-Type НЕ требуем: по условию важно «битый JSON → 400», а не заголовок.
  // Строгая проверка ломала бы совместимость — например, `curl -d` без
  // -H 'Content-Type: application/json' шлёт form-urlencoded с валидным JSON внутри.
  // Поэтому решает содержимое: не разобралось в JSON — invalid_input.
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("payload_too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")); // битый JSON → invalid_input
}

// Проверяем ответ модели по контракту, а не «на глаз»: тема из справочника,
// черновик — непустая строка после trim. Чужая тема (refund) и пробелы — сбой.
export function parseModelAnswer(raw) {
  if (typeof raw !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (!ALLOWED_TOPICS.has(parsed.topic)) return null;
  if (typeof parsed.draft !== "string" || parsed.draft.trim().length === 0) return null;
  return { topic: parsed.topic, draft: parsed.draft.trim() };
}

async function handleTriage(request, response) {
  const started = Date.now();
  let payload;
  try {
    payload = await readJson(request);
  } catch {
    log({ event: "invalid_input", reason: "body" });
    return json(response, 400, { status: "invalid_input" });
  }

  const text = payload?.text;
  if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_TEXT_LENGTH) {
    log({ event: "invalid_input", reason: "text" });
    return json(response, 400, { status: "invalid_input" });
  }

  let raw;
  try {
    raw = await classify(text, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
  } catch (error) {
    const reason = error?.name === "TimeoutError" || error?.name === "AbortError" ? "model_timeout" : "model_error";
    log({ event: "manual_review", reason, ms: Date.now() - started });
    return manualReview(response, reason);
  }

  const answer = parseModelAnswer(raw);
  if (!answer) {
    log({ event: "manual_review", reason: "invalid_model_answer", ms: Date.now() - started });
    return manualReview(response, "invalid_model_answer");
  }

  log({ event: "ready", topic: answer.topic, ms: Date.now() - started });
  return json(response, 200, { status: "ready", ...answer });
}

export function createTriageServer() {
  return createServer(async (request, response) => {
    const { method, url } = request;

    if (method === "GET" && STATIC.has(url)) {
      const asset = staticFiles.get(url);
      response.writeHead(200, {
        "Content-Type": asset.type,
        "Cache-Control": "no-store",
        ...PAGE_HEADERS,
      });
      response.end(asset.body);
      return;
    }

    if (url === "/api/triage") {
      if (method !== "POST") return json(response, 405, { status: "method_not_allowed" }, { Allow: "POST" });
      try {
        await handleTriage(request, response);
      } catch {
        log({ event: "server_error" });
        json(response, 500, { status: "server_error" });
      }
      return;
    }

    return json(response, 404, { status: "not_found" });
  });
}

// pathToFileURL, а не склейка "file://": путь с пробелами или кириллицей ломает URL.
const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`некорректный PORT: ${process.env.PORT}`);
    process.exit(1);
  }
  const server = createTriageServer().listen(port, "127.0.0.1", () => {
    console.log(`http://127.0.0.1:${server.address().port}`);
  });
  // Аккуратное завершение: закрываем соединения, а не обрываем по SIGKILL.
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close(() => process.exit(0)));
  }
}
