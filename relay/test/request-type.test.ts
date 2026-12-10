/**
 * Тип обращения с формы контактов: код из браузера → подпись в уведомлении.
 *
 * Клиент отправляет стабильный код (`consultation` / `subscription` / `single` /
 * `urgent`), а русская подпись выводится на сервере по словарю
 * `src/request-type.ts`. Так подпись не может разойтись с кодом: клиент её
 * вообще не присылает.
 *
 * Отдельно проверяется обратная совместимость: заявки, отправленные до
 * появления поля, приходят без `request_type` и должны обрабатываться как
 * раньше — просто без строки «Тип обращения».
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateLead, type LeadPayload, type ConsultPayload } from '../src/validate.ts';
import { composeTelegram } from '../src/telegram.ts';
import { composeEmail } from '../src/email.ts';
import { requestTypeLabel, isRequestType, REQUEST_TYPES } from '../src/request-type.ts';

const IDEM = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

/** Минимальная валидная заявка с формы контактов. */
function consultLead(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'consult',
    name: 'Марина Соколова',
    phone: '79613022112',
    contact_method: 'call',
    consent: true,
    consent_version: '2026-11-21',
    page: 'contact',
    idempotency_key: IDEM,
    ...extra,
  };
}

/** Прогон через настоящий валидатор, чтобы тест видел итоговый payload. */
/** Заявка вида `consult` — именно её присылает форма контактов. */
function accepted(extra: Record<string, unknown> = {}): ConsultPayload {
  const result = validateLead(consultLead(extra));
  assert.equal(result.ok, true, 'заявка должна проходить валидацию');
  const value = (result as { ok: true; value: LeadPayload }).value;
  assert.equal(value.kind, 'consult', 'форма контактов отправляет вид consult');
  return value as ConsultPayload;
}

const TG_OPTS = { siteName: 'Кадры-Про' };
const MAIL_OPTS = { siteName: 'Кадры-Про', to: 'm@example.ru' };

/** Строка «Тип обращения» в Telegram-уведомлении, либо null. */
function telegramRequestType(lead: LeadPayload): string | null {
  const text = composeTelegram(lead, 'K-42', TG_OPTS);
  const match = /Тип обращения: ([^\n<]+)/.exec(text);
  return match ? match[1].trim() : null;
}

/** Строка «Тип обращения» в письме, либо null. */
function emailRequestType(lead: LeadPayload): string | null {
  const mail = composeEmail(lead, 'K-42', MAIL_OPTS) as { text?: string };
  const text = mail.text ?? '';
  const match = /Тип обращения:\s*([^\n]+)/.exec(text);
  return match ? match[1].trim() : null;
}

test('словарь: все четыре кода имеют русскую подпись словами из формы', () => {
  assert.deepEqual([...REQUEST_TYPES], ['consultation', 'subscription', 'single', 'urgent']);
  assert.equal(requestTypeLabel('consultation'), 'Консультация');
  assert.equal(requestTypeLabel('subscription'), 'Абонентское обслуживание');
  assert.equal(requestTypeLabel('single'), 'Разовая услуга');
  assert.equal(requestTypeLabel('urgent'), 'Срочный вопрос');
});

test('словарь: пустое, отсутствующее и неизвестное значение подписи не дают', () => {
  for (const value of [undefined, null, '', 'templates', 'URGENT', ' consultation', 42, {}]) {
    assert.equal(requestTypeLabel(value), null, `значение ${JSON.stringify(value)} не должно переводиться`);
    assert.equal(isRequestType(value), false);
  }
});

test('каждый из четырёх кодов доходит до Telegram русской подписью', () => {
  const expected: [string, string][] = [
    ['consultation', 'Консультация'],
    ['subscription', 'Абонентское обслуживание'],
    ['single', 'Разовая услуга'],
    ['urgent', 'Срочный вопрос'],
  ];
  for (const [code, label] of expected) {
    const lead = accepted({ request_type: code });
    assert.equal(lead.request_type, code, `код сохраняется как есть: ${code}`);
    assert.equal(telegramRequestType(lead), label, `Telegram: ${code} → ${label}`);
    assert.equal(emailRequestType(lead), label, `письмо: ${code} → ${label}`);
  }
});

test('в уведомлении нет сырого кода — только русская подпись', () => {
  const lead = accepted({ request_type: 'subscription' });
  const text = composeTelegram(lead, 'K-42', TG_OPTS);
  assert.match(text, /Тип обращения: Абонентское обслуживание/);
  assert.doesNotMatch(text, /Тип обращения: subscription/, 'код не должен печататься в уведомлении');
});

test('отсутствие поля: старая заявка проходит и не получает строки «Тип обращения»', () => {
  /* Обратная совместимость: заявки, отправленные до появления поля, приходят
     без request_type. Они обязаны приниматься как раньше. */
  const lead = accepted();
  assert.equal(lead.request_type, undefined, 'поля нет — и это нормально');
  assert.equal(telegramRequestType(lead), null, 'строка «Тип обращения» не появляется');
  const text = composeTelegram(lead, 'K-42', TG_OPTS);
  assert.doesNotMatch(text, /Тип обращения/);
  /* Остальное содержимое уведомления на месте. */
  assert.match(text, /Имя: <b>Марина Соколова<\/b>/);
  assert.match(text, /Телефон:/);
});

test('пустая строка и null в поле ведут себя как отсутствие поля', () => {
  for (const value of ['', null, '   ']) {
    const lead = accepted({ request_type: value });
    assert.equal(lead.request_type, undefined, `значение ${JSON.stringify(value)} не сохраняется`);
    assert.equal(telegramRequestType(lead), null);
  }
});

test('неизвестный код не роняет заявку и не печатается в уведомлении', () => {
  /* Терять контакт человека из-за незнакомого кода нельзя: заявка проходит,
     но код отбрасывается — подписи для него нет, а печатать сырое значение
     в уведомлении бессмысленно. */
  /* 'consultation ' сюда НЕ входит: пробелы по краям срезает optText, и это
     нормальный код. Неизвестным считается только то, что не совпало после trim. */
  for (const bad of ['templates', 'URGENT', 'unknown', 'urgent; drop']) {
    const result = validateLead(consultLead({ request_type: bad }));
    assert.equal(result.ok, true, `заявка с кодом «${bad}» должна приниматься`);
    const lead = (result as { ok: true; value: LeadPayload }).value;
    assert.equal(lead.request_type, undefined, `неизвестный код «${bad}» не сохраняется`);
    assert.equal(telegramRequestType(lead), null, 'строки «Тип обращения» нет');
    assert.equal(emailRequestType(lead), null, 'в письме тоже нет сырой/неизвестной подписи');
  }
});

test('слишком длинное значение отклоняется как ошибка поля, а не молча', () => {
  const result = validateLead(consultLead({ request_type: 'x'.repeat(40) }));
  assert.equal(result.ok, false, 'значение длиннее 32 символов — ошибка валидации');
  const fields = (result as { ok: false; fields: Record<string, string> }).fields;
  assert.ok(fields.request_type, 'ошибка привязана к полю request_type');
});

test('тип обращения не влияет на услугу: templates сохраняется отдельно', () => {
  /* Два независимых поля. Тип обращения — «как со мной связаться»-контекст
     формы, услуга — что человеку нужно. Не должны перетирать друг друга. */
  const lead = accepted({ request_type: 'urgent', service: 'templates' });
  assert.equal(lead.request_type, 'urgent');
  assert.equal(lead.service, 'templates');
  assert.equal(telegramRequestType(lead), 'Срочный вопрос');

  const text = composeTelegram(lead, 'K-42', TG_OPTS);
  assert.match(text, /Услуга: templates/, 'услуга выводится своей строкой');
  assert.match(text, /Тип обращения: Срочный вопрос/, 'и тип — своей');
});

test('общий вопрос про templates не получает выдуманный ID шаблона', () => {
  const lead = accepted({ service: 'templates', message: 'Нужен совет по набору документов' });
  assert.equal(lead.service, 'templates');
  assert.equal(lead.request_type, undefined);
  const telegram = composeTelegram(lead, 'K-42', TG_OPTS);
  const email = composeEmail(lead, 'K-42', MAIL_OPTS);
  for (const out of [telegram, email.text, email.html]) {
    assert.match(out, /templates/);
    assert.match(out, /Нужен совет по набору документов/);
    assert.doesNotMatch(out, /\bШаблон:|\bID\s*:/i, 'общий вопрос остаётся консультацией, не заявкой на конкретный шаблон');
  }
});

test('вид заявки не подменяется типом обращения', () => {
  /* `kind` описывает вид заявки (consult/template/calculator/subscribe),
     `request_type` — радиогруппу формы. Смешивать нельзя. */
  const lead = accepted({ request_type: 'subscription' });
  assert.equal(lead.kind, 'consult', 'kind остаётся видом заявки');
  assert.notEqual(lead.kind, lead.request_type);
});
