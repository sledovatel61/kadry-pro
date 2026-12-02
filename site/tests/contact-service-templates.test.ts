/**
 * Тема «Шаблоны документов» на /contact.html: опция в списке услуг, предвыбор
 * из адреса `?service=templates` и попадание значения в заявку.
 *
 * Зачем это здесь. Кнопка «Задать вопрос» в блоке гарантий на /shablony.html
 * ведёт на `/contact.html?service=templates`, но такой опции в списке не было,
 * а параметр никто не читал. Человек приходил с конкретной темой, видел пустое
 * «Выберите услугу» и уходил, либо отвечал не на тот вопрос — в заявке про
 * шаблоны не оставалось никакого следа.
 *
 * Что важно в этих тестах:
 *   • проверяется поведение собранной страницы (какие option есть, что выбрано),
 *     а не пересказ исходника;
 *   • подстановка НЕ выдумывает идентификатор шаблона: ссылка его не содержит,
 *     значит заявка остаётся обычной консультацией с темой «Шаблоны документов»;
 *   • отправка не выполняется — `fetch` подменён счётчиком-заглушкой.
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
  /* Нужно, чтобы прогнать тело site.ts в окне: файл не модуль, побочные
     эффекты висят на DOMContentLoaded. */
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

/**
 * Собранная страница контактов. Приоритет — свежая сборка, но `npm test`
 * обязан проходить и на чистом дереве, поэтому есть второй источник:
 * закоммиченный в корень `contact.html`.
 */
const pagesDistPath = resolve(SITE_DIR, 'pages-dist/contact.html');
const builtContactPath = existsSync(pagesDistPath)
  ? pagesDistPath
  : resolve(REPO_ROOT, 'contact.html');

/** Исходник клиентских скриптов: `?service=` читает он, а модуля у него нет. */
const SITE_TS = readFileSync(resolve(SITE_DIR, 'src/client/site.ts'), 'utf8');

/**
 * Прогон `site.ts` на странице. Файл — не модуль (побочные эффекты на
 * DOMContentLoaded), поэтому выполняем его тело в окне jsdom напрямую: так мы
 * проверяем настоящий код страницы, а не копию логики в тесте.
 */
function runSiteScript(html: string, url: string) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const { document } = dom.window;
  const prevDoc = globalThis.document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevLocation = (globalThis as { location?: unknown }).location;

  globalThis.document = document;
  (globalThis as { window?: unknown }).window = dom.window;
  Object.defineProperty(globalThis, 'location', { value: dom.window.location, configurable: true });

  /* Выполняем тело site.ts в контексте окна. TS-типы в файле не встречаются
     (это обычный ES-код без аннотаций), поэтому eval безопасен и точен. */
  dom.window.eval(SITE_TS);
  /* DOMContentLoaded в jsdom уже прошёл к этому моменту — вызываем слушатели
     вручную: без этого побочные эффекты (табы, предвыбор) не сработают. */
  document.dispatchEvent(new dom.window.Event('DOMContentLoaded', { bubbles: false }));

  return {
    doc: document,
    win: dom.window,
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

/** Значения всех option в списке услуг формы контактов. */
function serviceValues(doc: Document): string[] {
  const select = doc.querySelector('form[data-lead-form] select[name="service"]');
  assert.ok(select, 'на /contact.html должен быть select[name="service"]');
  return [...(select as HTMLSelectElement).options].map((opt) => opt.value);
}

const contactsHtml = readFileSync(builtContactPath, 'utf8');

test('в списке услуг есть «Шаблоны документов» со значением templates', () => {
  const dom = new JSDOM(contactsHtml, { url: 'https://kadry-pro.ru/contact.html' });
  try {
    const select = dom.window.document.querySelector(
      'form[data-lead-form] select[name="service"]',
    ) as HTMLSelectElement | null;
    assert.ok(select, 'список услуг должен существовать');
    const option = [...select.options].find((opt) => opt.value === 'templates');
    assert.ok(option, 'нужна опция value="templates"');
    assert.equal(option.textContent.trim(), 'Шаблоны документов');
  } finally {
    dom.window.close();
  }
});

test('«Шаблоны документов» не вытеснили существующие услуги и стоят перед «Другое»', () => {
  const dom = new JSDOM(contactsHtml, { url: 'https://kadry-pro.ru/contact.html' });
  try {
    const values = serviceValues(dom.window.document);
    /* Прежний состав — 11 услуг плюс пустой пункт «Выберите услугу». */
    for (const kept of [
      'subscription_start',
      'subscription_business',
      'subscription_max',
      'audit',
      'git_prep',
      'lna_package',
      'lna_single',
      'sout',
      'recruiting',
      'consultation',
      'other',
    ]) {
      assert.ok(values.includes(kept), `услуга «${kept}» должна остаться в списке`);
    }
    assert.equal(values.length, 13, 'пустой пункт + 11 прежних услуг + «Шаблоны документов»');
    assert.equal(
      values.indexOf('templates'),
      values.indexOf('consultation') - 1,
      '«Шаблоны» стоят перед «Консультация»',
    );
  } finally {
    dom.window.close();
  }
});

test('?service=templates предвыбирает «Шаблоны документов»', () => {
  const page = runSiteScript(contactsHtml, 'https://kadry-pro.ru/contact.html?service=templates');
  try {
    const select = page.doc.querySelector(
      'form[data-lead-form] select[name="service"]',
    ) as HTMLSelectElement;
    assert.equal(select.value, 'templates', 'тема должна подставиться из адреса');
    assert.equal(select.selectedIndex, 10, 'выбран именно пункт «Шаблоны документов»');
    assert.equal(select.options[select.selectedIndex].textContent?.trim(), 'Шаблоны документов');
  } finally {
    page.cleanup();
  }
});

test('?service=templates не подставляет идентификатор шаблона: ссылка его не содержит', () => {
  /* Кнопка «Задать вопрос» — общий вопрос по шаблонам, а не заказ карточки.
     Если бы мы «дорисовали» сюда id/цену, в заявку ушло бы то, чего человек
     не выбирал. Поэтому проверяем, что в URL нет template-параметров, и что
     предвыбор их не создаёт. */
  const url = 'https://kadry-pro.ru/contact.html?service=templates';
  const page = runSiteScript(contactsHtml, url);
  try {
    const form = page.doc.querySelector('form[data-lead-form]') as HTMLFormElement;
    assert.equal(form.dataset.template ?? '', '', 'data-template не должен появляться');
    assert.equal(form.dataset.leadKind ?? '', '', 'тип заявки остаётся обычным (не template)');
    const payload = buildPayload(form, Date.now(), 'idem-templates');
    assert.equal(payload.kind, 'consult', 'заявка уходит как обычная консультация');
    assert.equal(payload.template, undefined, 'блока template в заявке быть не должно');
    assert.equal(payload.service, 'templates');
  } finally {
    page.cleanup();
  }
});

test('неизвестное ?service=… не выбирает ничего и не падает', () => {
  for (const bad of ['nonexistent', 'TEMPLATES', 'templates ', '', 'subscription_unknown']) {
    const url = `https://kadry-pro.ru/contact.html?service=${encodeURIComponent(bad)}`;
    const page = runSiteScript(contactsHtml, url);
    try {
      const select = page.doc.querySelector(
        'form[data-lead-form] select[name="service"]',
      ) as HTMLSelectElement;
      assert.equal(select.value, '', `значение «${bad}» не должно ничего выбирать`);
      assert.equal(select.selectedIndex, 0, `«${bad}» оставляет плейсхолдер «Выберите услугу»`);
      const payload = buildPayload(
        page.doc.querySelector('form[data-lead-form]') as HTMLFormElement,
        Date.now(),
        'idem-bad',
      );
      assert.equal(payload.service, undefined, 'неизвестная услуга не попадает в заявку');
    } finally {
      page.cleanup();
    }
  }
});

test('без параметра форма остаётся пустой, ручной выбор работает', () => {
  const page = runSiteScript(contactsHtml, 'https://kadry-pro.ru/contact.html');
  try {
    const form = page.doc.querySelector('form[data-lead-form]') as HTMLFormElement;
    const select = form.querySelector('select[name="service"]') as HTMLSelectElement;
    assert.equal(select.value, '', 'без ?service= ничего не предвыбрано');

    /* Обычное ручное заполнение: человек сам выбирает другую услугу. */
    select.value = 'audit';
    const payload = buildPayload(form, Date.now(), 'idem-manual');
    assert.equal(payload.service, 'audit', 'ручной выбор уходит в заявку как есть');
    assert.equal(payload.kind, 'consult');
  } finally {
    page.cleanup();
  }
});

test('ручной выбор перекрывает предвыбор из адреса', () => {
  const page = runSiteScript(contactsHtml, 'https://kadry-pro.ru/contact.html?service=templates');
  try {
    const form = page.doc.querySelector('form[data-lead-form]') as HTMLFormElement;
    const select = form.querySelector('select[name="service"]') as HTMLSelectElement;
    assert.equal(select.value, 'templates');

    select.value = 'sout';
    const payload = buildPayload(form, Date.now(), 'idem-override');
    assert.equal(payload.service, 'sout', 'человек вправе передумать — берём его выбор');
  } finally {
    page.cleanup();
  }
});

test('ссылка «Задать вопрос» на /shablony.html ведёт на ?service=templates', () => {
  const shablonyPath = existsSync(resolve(SITE_DIR, 'pages-dist/shablony.html'))
    ? resolve(SITE_DIR, 'pages-dist/shablony.html')
    : resolve(REPO_ROOT, 'shablony.html');
  const html = readFileSync(shablonyPath, 'utf8');
  assert.match(
    html,
    /href="\/contact\.html\?service=templates"/,
    'точка входа должна остаться прежней — чиним приёмник, а не ссылку',
  );
});

test('отправка не выполняется: fetch не вызывается при сборке payload', () => {
  /* Страховка: тесты выше собирают тело заявки и не должны ничего отправлять. */
  let calls = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error('BLOCKED_BY_TEST');
  }) as typeof globalThis.fetch;
  try {
    const page = runSiteScript(contactsHtml, 'https://kadry-pro.ru/contact.html?service=templates');
    try {
      buildPayload(
        page.doc.querySelector('form[data-lead-form]') as HTMLFormElement,
        Date.now(),
        'idem-no-send',
      );
      assert.equal(calls, 0, 'buildPayload не должен делать сетевых вызовов');
    } finally {
      page.cleanup();
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});
