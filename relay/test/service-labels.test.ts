/**
 * Названия услуг в уведомлениях Марии.
 *
 * Проверяем не только словарь, но и оба канала целиком: Telegram (HTML-разметка)
 * и почту — текстовую версию и HTML. Раньше код услуги уходил в уведомление
 * как есть («Услуга: subscription_business»), и Мария видела строку из селекта
 * вместо названия тарифа.
 *
 * Важно: правится ТОЛЬКО отображение. Код услуги в запросе остаётся
 * техническим, поэтому здесь же закреплено, что `lead.service` не переписан.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateLead } from '../src/validate.ts';
import { composeTelegram } from '../src/telegram.ts';
import { composeEmail } from '../src/email.ts';
import { SERVICE_LABELS, serviceLabel } from '../src/service-labels.ts';

const ORIGIN_PAGE = 'services';

/** Заявка-услуга с заданным кодом; остальное — минимально валидное. */
function consultLead(service: string) {
  const v = validateLead({
    kind: 'consult',
    name: 'Иван Петров',
    phone: '+7 (961) 302-21-12',
    contact_method: 'call',
    consent: true,
    consent_version: '2026-11-21',
    page: ORIGIN_PAGE,
    idempotency_key: crypto.randomUUID(),
    service,
    message: 'Проверка названия услуги',
  });
  assert.equal(v.ok, true, `заявка должна проходить валидацию: ${JSON.stringify(v)}`);
  return v.value;
}

test('словарь: тариф «Бизнес» и остальные известные услуги названы по-русски', () => {
  assert.equal(serviceLabel('subscription_business'), 'Абонентское обслуживание — тариф «Бизнес»');
  assert.equal(serviceLabel('subscription_start'), 'Абонентское обслуживание — тариф «Старт»');
  assert.equal(serviceLabel('subscription_max'), 'Абонентское обслуживание — тариф «Максимум»');

  /* Старый общий код: тариф неизвестен — называем услугу общо, без догадок. */
  assert.equal(serviceLabel('subscription'), 'Абонентское обслуживание');
  assert.doesNotMatch(serviceLabel('subscription') as string, /«/);

  /* Остальные коды, которые реально присылают формы. */
  for (const code of ['audit', 'git_prep', 'lna_package', 'lna_single', 'sout', 'recruiting', 'consultation', 'other', 'git', 'lna', 'voinskiy']) {
    assert.ok((SERVICE_LABELS[code] ?? '').length > 2, `для кода ${code} должно быть название`);
    assert.equal(serviceLabel(code), SERVICE_LABELS[code]);
  }

  /* Неизвестный код не глотаем: показываем как есть, чтобы Мария видела факт. */
  assert.equal(serviceLabel('promo_2027'), 'promo_2027');
  /* Пустая услуга — строки в уведомлении нет вовсе. */
  assert.equal(serviceLabel(''), null);
  assert.equal(serviceLabel(null), null);
  assert.equal(serviceLabel('   '), null);
});

test('ключ проверяется на принадлежность словарю: constructor и родня не подменяют подпись', () => {
  /* Регрессия. Раньше подпись читалась как `SERVICE_LABELS[code]`, и код
     `constructor` возвращал функцию из прототипа Object: в Telegram уходило
     `function Object() { [native code] }`. Код услуги — данные из запроса,
     поэтому унаследованные ключи обязаны отображаться исходной строкой. */
  for (const code of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf', 'isPrototypeOf']) {
    assert.equal(serviceLabel(code), code, `код ${code} должен вернуться как есть`);
  }

  /* Та же защита на уровне каналов — проверяем все три представления. */
  for (const code of ['constructor', 'toString', '__proto__']) {
    const lead = consultLead(code);
    const tg = composeTelegram(lead, 'K-1127-9050', { siteName: 'Кадры-Про' });
    const mail = composeEmail(lead, 'K-1127-9050', { siteName: 'Кадры-Про' });

    assert.ok(tg.includes(`Услуга: ${code}\n`), `Telegram должен показать исходный код ${code}`);
    assert.ok(mail.text.includes(`Услуга: ${code}\n`), `текст письма должен показать исходный код ${code}`);
    assert.ok(mail.html.includes(`>${code}<`), `HTML письма должен показать исходный код ${code}`);

    for (const out of [tg, mail.text, mail.html]) {
      assert.doesNotMatch(out, /native code|\[object Object\]/, 'в уведомление не должен попасть объект из прототипа');
      assert.doesNotMatch(out, /function /, 'в уведомление не должна попасть функция из прототипа');
    }
  }
});

test('словарь не меняется во время работы', () => {
  assert.equal(Object.isFrozen(SERVICE_LABELS), true, 'словарь заморожен: правка извне меняла бы уведомления');
  assert.throws(() => {
    (SERVICE_LABELS as Record<string, string>).subscription_business = 'подмена';
  }, 'запись в заморожённый словарь должна падать');
  assert.equal(serviceLabel('subscription_business'), 'Абонентское обслуживание — тариф «Бизнес»');
});

test('Telegram: вместо кода приходит название тарифа', () => {
  const lead = consultLead('subscription_business');
  const tg = composeTelegram(lead, 'K-1127-9001', { siteName: 'Кадры-Про' });

  assert.match(tg, /Услуга: Абонентское обслуживание — тариф «Бизнес»/);
  assert.doesNotMatch(tg, /subscription_business/, 'код услуги не должен утекать в уведомление');
  /* Контракт запроса не изменился: в самом payload код остался техническим. */
  assert.equal(lead.kind !== 'calculator' && lead.kind !== 'template' ? lead.service : null,
    'subscription_business');
});

test('Telegram: «Старт» и «Максимум» тоже названы, старый subscription — без тарифа', () => {
  const start = composeTelegram(consultLead('subscription_start'), 'K-1127-9002', { siteName: 'Кадры-Про' });
  const max = composeTelegram(consultLead('subscription_max'), 'K-1127-9003', { siteName: 'Кадры-Про' });
  const legacy = composeTelegram(consultLead('subscription'), 'K-1127-9004', { siteName: 'Кадры-Про' });

  assert.match(start, /Услуга: Абонентское обслуживание — тариф «Старт»/);
  assert.match(max, /Услуга: Абонентское обслуживание — тариф «Максимум»/);
  assert.match(legacy, /Услуга: Абонентское обслуживание\n/);
  assert.doesNotMatch(legacy, /тариф «/, 'для старого кода тариф угадывать нельзя');
});

test('Telegram: разовые услуги переведены, неизвестный код виден как есть', () => {
  const git = composeTelegram(consultLead('git_prep'), 'K-1127-9005', { siteName: 'Кадры-Про' });
  const audit = composeTelegram(consultLead('audit'), 'K-1127-9006', { siteName: 'Кадры-Про' });
  const unknown = composeTelegram(consultLead('promo_2027'), 'K-1127-9007', { siteName: 'Кадры-Про' });

  assert.match(git, /Услуга: Подготовка к проверке ГИТ/);
  assert.match(audit, /Услуга: Аудит кадрового учёта/);
  assert.match(unknown, /Услуга: promo_2027/);
});

test('почта: та же подпись в текстовой версии', () => {
  const lead = consultLead('subscription_business');
  const mail = composeEmail(lead, 'K-1127-9101', { siteName: 'Кадры-Про' });

  assert.match(mail.text, /Услуга: Абонентское обслуживание — тариф «Бизнес»/);
  assert.doesNotMatch(mail.text, /Услуга: subscription_business/);
});

test('почта: та же подпись в HTML-версии', () => {
  const lead = consultLead('subscription_business');
  const mail = composeEmail(lead, 'K-1127-9102', { siteName: 'Кадры-Про' });

  assert.match(mail.html, /Абонентское обслуживание — тариф «Бизнес»/);
  /* В HTML строка лежит в отдельной ячейке таблицы, без экранирования кавычек. */
  assert.match(mail.html, /Услуга<\/td>/);
  assert.doesNotMatch(mail.html, /subscription_business/);
});

test('почта: текст и HTML не расходятся ни на одной известной услуге', () => {
  for (const code of Object.keys(SERVICE_LABELS)) {
    const lead = consultLead(code);
    const mail = composeEmail(lead, 'K-1127-9200', { siteName: 'Кадры-Про' });
    const tg = composeTelegram(lead, 'K-1127-9200', { siteName: 'Кадры-Про' });
    const label = SERVICE_LABELS[code];

    assert.ok(mail.text.includes(`Услуга: ${label}`), `текст письма для ${code}`);
    assert.ok(mail.html.includes(label), `HTML письма для ${code}`);
    assert.ok(tg.includes(`Услуга: ${label}`), `Telegram для ${code}`);
    assert.ok(!mail.text.includes(`Услуга: ${code}\n`), `в письме остался сырой код ${code}`);
    assert.ok(!tg.includes(`Услуга: ${code}\n`), `в Telegram остался сырой код ${code}`);
  }
});

test('старый subscription: письмо и Telegram называют услугу одинаково и без тарифа', () => {
  const lead = consultLead('subscription');
  const mail = composeEmail(lead, 'K-1127-9300', { siteName: 'Кадры-Про' });
  const tg = composeTelegram(lead, 'K-1127-9300', { siteName: 'Кадры-Про' });

  assert.match(mail.text, /Услуга: Абонентское обслуживание\n/);
  assert.match(tg, /Услуга: Абонентское обслуживание\n/);
  assert.doesNotMatch(mail.text, /тариф/);
  assert.doesNotMatch(tg, /тариф/);
});

test('заявка без услуги не получает пустую строку «Услуга:»', () => {
  const v = validateLead({
    kind: 'consult',
    name: 'Иван Петров',
    phone: '+7 (961) 302-21-12',
    contact_method: 'call',
    consent: true,
    consent_version: '2026-11-21',
    page: 'contact',
    idempotency_key: crypto.randomUUID(),
  });
  assert.equal(v.ok, true);
  const mail = composeEmail(v.value, 'K-1127-9400', { siteName: 'Кадры-Про' });
  const tg = composeTelegram(v.value, 'K-1127-9400', { siteName: 'Кадры-Про' });

  assert.doesNotMatch(mail.text, /Услуга:/);
  assert.doesNotMatch(tg, /Услуга:/);
});
