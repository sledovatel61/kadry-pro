/**
 * «Тип обращения» с /contact.html на клиенте: код доходит до тела заявки.
 *
 * Раньше радиогруппа «Тип обращения» существовала только в разметке: она
 * переключала блок «Количество сотрудников», но в заявку не попадала вовсе —
 * `buildPayload` это поле не читал. Мария видела заявку без типа, хотя человек
 * его выбрал.
 *
 * Здесь проверяется именно клиентская половина контракта: в тело уходит
 * СТАБИЛЬНЫЙ КОД (`consultation`/`subscription`/`single`/`urgent`), а не русская
 * подпись — подпись живёт в словаре воркера (`relay/src/request-type.ts`),
 * чтобы она не могла разойтись с кодом.
 *
 * Отправка не выполняется: `fetch` подменён счётчиком-заглушкой.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error jsdom поставляется без встроенных .d.ts в devDependencies проекта
import { JSDOM as RawJSDOM } from 'jsdom';

interface JSDOMWindow {
  document: Document;
  location: Location;
  Event: typeof Event;
  getComputedStyle: typeof getComputedStyle;
  eval(code: string): unknown;
  close(): void;
}
const JSDOM = RawJSDOM as unknown as new (
  html: string,
  options?: { url?: string; runScripts?: 'outside-only' | 'dangerously' },
) => { window: JSDOMWindow };

process.env.PUBLIC_LEADS_ENDPOINT = 'https://kadry-leads.ats439.workers.dev';

const { buildPayload } = await import('../src/client/leads-form.ts');

const SITE_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(SITE_DIR, '..');
const pagesDistPath = resolve(SITE_DIR, 'pages-dist/contact.html');
const builtContactPath = existsSync(pagesDistPath)
  ? pagesDistPath
  : resolve(REPO_ROOT, 'contact.html');

const contactsHtml = readFileSync(builtContactPath, 'utf8');
const SITE_TS = readFileSync(resolve(SITE_DIR, 'src/client/site.ts'), 'utf8');

/** Заполненная форма контактов с выбранным типом обращения. */
function mountForm(type: string | null) {
  const dom = new JSDOM(contactsHtml, {
    url: 'https://kadry-pro.ru/contact.html',
    runScripts: 'outside-only',
  });
  const { document } = dom.window;
  const prevDoc = globalThis.document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevLocation = (globalThis as { location?: unknown }).location;

  globalThis.document = document;
  (globalThis as { window?: unknown }).window = dom.window;
  Object.defineProperty(globalThis, 'location', { value: dom.window.location, configurable: true });

  dom.window.eval(SITE_TS);
  document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));

  const form = document.querySelector('form[data-lead-form]') as HTMLFormElement;
  assert.ok(form, 'на /contact.html должна быть форма заявки');

  if (type !== null) {
    const radio = form.querySelector<HTMLInputElement>(
      `input[name="request_type"][value="${type}"]`,
    );
    assert.ok(radio, `в форме должна быть радиокнопка «${type}»`);
    radio.checked = true;
    radio.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }

  (form.querySelector('[name="name"]') as HTMLInputElement).value = 'Марина Соколова';
  (form.querySelector('[name="phone"]') as HTMLInputElement).value = '+7 961 302-21-12';
  (form.querySelector('[name="consent"]') as HTMLInputElement).checked = true;

  return {
    form,
    doc: document,
    selected: () => [...form.querySelectorAll<HTMLInputElement>('input[name="request_type"]:checked')]
      .map((r) => r.value),
    cleanup() {
      globalThis.document = prevDoc;
      (globalThis as { window?: unknown }).window = prevWin;
      if (prevLocation !== undefined) {
        Object.defineProperty(globalThis, 'location', { value: prevLocation, configurable: true });
      }
      dom.window.close();
    },
  };
}

test('все четыре варианта типа обращения доходят до тела заявки стабильным кодом', () => {
  const expected = ['consultation', 'subscription', 'single', 'urgent'];
  for (const code of expected) {
    const page = mountForm(code);
    try {
      assert.deepEqual(page.selected(), [code], `в форме отмечен «${code}»`);
      const payload = buildPayload(page.form, Date.now(), 'idem-rq');
      assert.equal(payload.request_type, code, `в тело уходит код «${code}»`);
    } finally {
      page.cleanup();
    }
  }
});

test('русская подпись НЕ уходит с клиента — только код', () => {
  /* Подпись выводится на сервере по словарю. Если бы клиент присылал её
     отдельным полем, она могла бы разойтись с кодом. */
  const page = mountForm('urgent');
  try {
    const payload = buildPayload(page.form, Date.now(), 'idem-rq');
    assert.equal(payload.request_type, 'urgent');
    const json = JSON.stringify(payload);
    assert.doesNotMatch(json, /Срочный вопрос/, 'подписи в теле быть не должно');
    assert.equal(
      Object.prototype.hasOwnProperty.call(payload, 'request_type_label'),
      false,
      'отдельного поля с подписью нет',
    );
  } finally {
    page.cleanup();
  }
});

test('смена варианта меняет код в теле', () => {
  const page = mountForm('consultation');
  try {
    const first = buildPayload(page.form, Date.now(), 'idem-rq');
    assert.equal(first.request_type, 'consultation');

    const other = page.form.querySelector<HTMLInputElement>(
      'input[name="request_type"][value="single"]',
    )!;
    other.checked = true;
    other.dispatchEvent(new page.doc.defaultView!.Event('change', { bubbles: true }));

    const second = buildPayload(page.form, Date.now(), 'idem-rq2');
    assert.equal(second.request_type, 'single', 'новый выбор попадает в тело');
  } finally {
    page.cleanup();
  }
});

test('услуга templates сохраняется отдельно от типа обращения', () => {
  const page = mountForm('urgent');
  try {
    const select = page.form.querySelector('select[name="service"]') as HTMLSelectElement;
    select.value = 'templates';
    const payload = buildPayload(page.form, Date.now(), 'idem-rq');
    assert.equal(payload.request_type, 'urgent', 'тип обращения на месте');
    assert.equal(payload.service, 'templates', 'услуга на месте — поля независимы');
  } finally {
    page.cleanup();
  }
});

test('форма без выбранного типа: поля в теле нет, заявка остаётся рабочей', () => {
  const page = mountForm(null);
  try {
    /* Снимаем отметку со всех радио — так выглядел бы старый клиент. */
    for (const radio of page.form.querySelectorAll<HTMLInputElement>('input[name="request_type"]')) {
      radio.checked = false;
    }
    const payload = buildPayload(page.form, Date.now(), 'idem-rq');
    assert.equal(payload.request_type, undefined, 'поля нет — старые заявки не ломаются');
    assert.equal(payload.kind, 'consult');
    assert.equal(payload.name, 'Марина Соколова');
  } finally {
    page.cleanup();
  }
});

test('сборка тела не делает сетевых вызовов', () => {
  let calls = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error('BLOCKED_BY_TEST');
  }) as typeof globalThis.fetch;
  try {
    const page = mountForm('subscription');
    try {
      buildPayload(page.form, Date.now(), 'idem-rq');
      assert.equal(calls, 0, 'buildPayload не отправляет заявку');
    } finally {
      page.cleanup();
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});
