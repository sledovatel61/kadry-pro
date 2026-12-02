/**
 * Тип обращения с формы контактов: коды и их русские подписи.
 *
 * Зачем словарь на сервере. Клиент отправляет стабильный код
 * (`consultation` / `subscription` / `single` / `urgent`), а человек читает
 * подпись. Если бы подпись шла с клиента отдельным полем, она могла бы
 * разойтись с кодом — и в заявке оказалось бы «Абонентское обслуживание» при
 * коде `urgent`. Поэтому подпись выводится здесь, из одного источника.
 *
 * Поле необязательное: заявки, отправленные до появления `request_type`,
 * приходят без него и обрабатываются как раньше — просто без строки «Тип
 * обращения». Неизвестный код тоже не роняет заявку: подписи нет, код
 * сохраняется как есть, строка в уведомлении не выводится.
 */

/** Допустимые коды. Совпадают со `value` радиокнопок на /contact.html. */
export const REQUEST_TYPES = ['consultation', 'subscription', 'single', 'urgent'] as const;

export type RequestType = (typeof REQUEST_TYPES)[number];

/** Русские подписи ровно теми словами, что видит человек в форме. */
const LABELS: Record<RequestType, string> = {
  consultation: 'Консультация',
  subscription: 'Абонентское обслуживание',
  single: 'Разовая услуга',
  urgent: 'Срочный вопрос',
};

/** Известен ли код. Нужен и валидатору, и проверке перед выводом. */
export function isRequestType(value: unknown): value is RequestType {
  return typeof value === 'string' && (REQUEST_TYPES as readonly string[]).includes(value);
}

/**
 * Русская подпись для кода, либо `null`.
 *
 * `null` возвращается для пустого, отсутствующего и неизвестного значения —
 * вызывающая сторона просто не добавляет строку. Так неизвестный код не
 * печатается в уведомлении как есть и не выглядит осмысленным.
 */
export function requestTypeLabel(value: unknown): string | null {
  if (!isRequestType(value)) return null;
  return LABELS[value];
}
