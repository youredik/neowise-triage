// Чистая функция состояния экрана: её можно тестировать без браузера.
// Правило, которое здесь зашито и проверяется тестом: при любом состоянии,
// кроме ready, предыдущий черновик обязан быть очищен — иначе менеджер увидит
// старый текст рядом с сообщением о сбое и отправит его клиенту.

export const TOPIC_LABELS = {
  delivery: "Доставка",
  pricing: "Цены и стоимость",
  other: "Прочее",
};

/** Тема для экрана: человеческое название и код из контракта — чтобы и менеджер,
 *  и автотест видели одно и то же («Доставка (delivery)»). */
export function topicText(topic) {
  const label = TOPIC_LABELS[topic];
  return label ? `${label} (${topic})` : topic;
}

export const MANUAL_REASON = "Модель не дала пригодного ответа — тема и черновик не сформированы.";
export const INVALID_REASON = "Нужен непустой текст заявки.";

/**
 * @param {number} httpStatus
 * @param {unknown} payload
 * @returns {{state: "ready"|"manual"|"invalid", topic: string, draft: string, reason: string}}
 */
export function resolveView(httpStatus, payload) {
  const empty = { topic: "", draft: "" };

  if (httpStatus === 400 || (payload && payload.status === "invalid_input")) {
    return { state: "invalid", ...empty, reason: INVALID_REASON };
  }
  if (httpStatus !== 200) {
    return { state: "manual", ...empty, reason: "Сервис недоступен — попробуйте ещё раз или разберите вручную." };
  }
  const data = payload && typeof payload === "object" ? payload : {};
  const topic = typeof data.topic === "string" ? data.topic : "";
  const draft = typeof data.draft === "string" ? data.draft : "";
  if (data.status === "ready" && TOPIC_LABELS[topic] && draft.trim().length > 0) {
    return { state: "ready", topic: topicText(topic), draft: draft.trim(), reason: "" };
  }
  return { state: "manual", ...empty, reason: MANUAL_REASON };
}
