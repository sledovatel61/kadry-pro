/**
 * Локальная отправка заявки ЧЕРЕЗ MOCK: сеть не используется.
 * Проверяет, что тема «Шаблоны документов» доходит до тела запроса.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const SITE = resolve(import.meta.dirname, '.');
process.env.PUBLIC_LEADS_ENDPOINT = 'https://kadry-leads.ats439.workers.dev';
const { wireLeadForms } = await import(SITE + '/src/client/leads-form.ts');

const html = readFileSync(SITE + '/pages-dist/contact.html', 'utf8');

async function run(url, { manual } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const doc = dom.window.document;
  globalThis.document = doc;
  globalThis.window = dom.window;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  Object.defineProperty(globalThis, 'location', { value: dom.window.location, configurable: true });

  // site.ts отвечает за предвыбор из адреса
  dom.window.eval(readFileSync(SITE + '/src/client/site.ts', 'utf8'));
  doc.dispatchEvent(new dom.window.Event('DOMContentLoaded'));

  const captured = [];
  globalThis.fetch = (async (input, init) => {
    captured.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new dom.window.Response(JSON.stringify({ ok: true, ticket: 'TEST-1', delivered: { telegram: true, email: true } }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  });

  wireLeadForms({ mask: false });
  const form = doc.querySelector('form[data-lead-form]');
  const select = form.querySelector('select[name="service"]');
  if (manual) select.value = manual;
  form.querySelector('[name="name"]').value = 'Тест Тестов';
  form.querySelector('[name="phone"]').value = '+7 961 000-00-00';
  form.querySelector('[name="consent"]').checked = true;
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 400));

  const out = {
    url: dom.window.location.href,
    selected: select.value,
    selectedLabel: select.options[select.selectedIndex]?.textContent?.trim(),
    fetchCalls: captured.length,
    sentService: captured[0]?.body?.service,
    sentKind: captured[0]?.body?.kind,
    sentTemplate: captured[0]?.body?.template,
    endpoint: captured[0]?.url,
  };
  dom.window.close();
  return out;
}

const scenarios = [
  ['из «Задать вопрос» (?service=templates)', 'https://kadry-pro.ru/contact.html?service=templates', {}],
  ['ручной выбор «Шаблоны документов»', 'https://kadry-pro.ru/contact.html', { manual: 'templates' }],
  ['без параметра, ничего не выбрано', 'https://kadry-pro.ru/contact.html', {}],
  ['неизвестное значение ?service=nonexistent', 'https://kadry-pro.ru/contact.html?service=nonexistent', {}],
  ['ручной выбор перекрывает параметр', 'https://kadry-pro.ru/contact.html?service=templates', { manual: 'audit' }],
];

for (const [name, url, opts] of scenarios) {
  const r = await run(url, opts);
  console.log(`\n### ${name}`);
  console.log(`  выбрано в форме: ${JSON.stringify(r.selected)} (${r.selectedLabel})`);
  console.log(`  запросов к сервису: ${r.fetchCalls}`);
  console.log(`  service в теле: ${JSON.stringify(r.sentService)}`);
  console.log(`  kind: ${JSON.stringify(r.sentKind)} | template: ${JSON.stringify(r.sentTemplate)}`);
}
console.log('\nСеть не использовалась: fetch подменён моком.');
