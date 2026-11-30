/**
 * Проверка «с телефона» двух действующих маршрутов — без браузера и без отправки.
 *
 *   Маршрут А: /audit.html → заполнить форму → нажать «Отправить заявку».
 *   Маршрут Б: /shablony.html → найти карточку бесплатного шаблона → взять ссылку
 *              на DOCX (и убедиться, что у платных карточек таких ссылок нет).
 *
 * Почему jsdom. Chromium/Playwright в песочнице нет, TLS к kadry-pro.ru и
 * *.workers.dev закрыт. Поэтому берём ровно ту сборку, которую публикует
 * GitHub Pages (site/pages-dist, содержимое совпадает с корнем репозитория),
 * и поднимаем её в jsdom с реальными обработчиками `leads-form.ts` и
 * `template-modal.ts`.
 *
 * Чего этот прогон НЕ доказывает (важно для отчёта):
 *   - как это выглядит и ощущается на настоящем телефоне (тап-цели, клавиатура,
 *     safe-area, переносы). CSS в jsdom не раскладывается.
 *   - что Google Drive отдаст файл. Внешний хост проверяется отдельно, через
 *     Drive API (см. отчёт): существование, размер и «доступ по ссылке».
 *   - что заявка дойдёт до Марии. Отправки нет by design: тестовых заявок на
 *     бою не делаем. `fetch` подменён, тело запроса только печатается.
 *
 * Запуск (из site/, где лежит jsdom):
 *   node ../agents/agent-03/phone-route-check.mjs
 *   node ../agents/agent-03/phone-route-check.mjs --pages /tmp/mainroot
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SITE = resolve(import.meta.dirname, '..', '..', 'site');
const { JSDOM } = await import(resolve(SITE, 'node_modules/jsdom/lib/api.js'));

const argPages = process.argv.indexOf('--pages');
const PAGES = argPages > -1 ? resolve(process.argv[argPages + 1]) : resolve(SITE, 'pages-dist');
if (!existsSync(resolve(PAGES, 'audit.html'))) {
  console.error(`Нет ${PAGES}/audit.html. Соберите: cd site && npm run build:root`);
  process.exit(2);
}

process.env.PUBLIC_LEADS_ENDPOINT = 'https://kadry-leads.ats439.workers.dev';
const { wireLeadForms, buildPayload, validateForm } = await import(resolve(SITE, 'src/client/leads-form.ts'));
const { normalizePhone } = await import(resolve(SITE, 'src/shared/leads-endpoint.ts'));

const BASE = 'https://kadry-pro.ru';
const out = { pages: PAGES, checks: [], payload: null, docxCards: [], freeCards: 0, paidWithLink: 0, notes: [] };
const add = (ok, name, detail) => out.checks.push({ ok, name, detail });

/** Поднять страницу и повесить на неё боевые обработчики. */
function mount(file) {
  const dom = new JSDOM(readFileSync(resolve(PAGES, file), 'utf8'), { url: `${BASE}/${file}` });
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    getComputedStyle: globalThis.getComputedStyle,
    fetch: globalThis.fetch,
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  return {
    dom,
    doc: dom.window.document,
    win: dom.window,
    restore() {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.getComputedStyle = saved.getComputedStyle;
      globalThis.fetch = saved.fetch;
      dom.window.close();
    },
  };
}

const OK_JSON = (body, status) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/* ==================== Маршрут А: /audit.html → форма ==================== */

{
  const { doc, win, restore } = mount('audit.html');
  const sent = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/health')) return OK_JSON({ ok: true }, 200);
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return OK_JSON({ ticket: 'K-1123-0001', status: 'accepted', delivered: { telegram: true, email: true } }, 201);
  };

  try {
    wireLeadForms({ mask: true });
    const form = doc.getElementById('lead-audit');
    add(Boolean(form), 'А1 форма #lead-audit на месте', form ? 'есть' : 'НЕТ');

    /* Как человек на телефоне: тап по полю, ввод с восьмёрки, комментарий. */
    const put = (name, value) => {
      const el = form.querySelector(`[name="${name}"]`);
      if (el) el.value = value;
      return Boolean(el);
    };
    put('name', 'Пётр Иванов');
    put('phone', '89613022112');
    put('comment', 'Нужен аудит перед проверкой ГИТ, штат 18 человек');
    form.querySelector('[name="consent"]').checked = true;

    add(validateForm(form), 'А2 заполненная форма проходит проверку клиента', 'ok');

    const payload = buildPayload(form, Date.now() - 12_000, '11111111-2222-4333-8444-555555555555');
    out.payload = payload;
    add(payload.kind === 'consult', 'А3 тип заявки — консультация (data-lead-kind нет)', payload.kind);
    add(payload.service === 'audit', 'А4 услуга = audit (Мария увидит «Аудит кадрового учёта»)', String(payload.service));
    add(payload.phone === '79613022112', 'А5 телефон нормализован', payload.phone);
    add(payload.message.length > 0, 'А6 комментарий доходит (поле называется comment)', String(payload.message));
    add(payload.consent === true && payload.consent_version === '2026-11-21', 'А7 согласие и его версия', payload.consent_version);
    /* Ловушка на audit.html — офскрин (left:-9999px), а не display:none. Флаг
       ОБЯЗАН быть false: иначе автозаполнение телефона, вписавшее в неё
       «ООО Ромашка», превратит живую заявку в «бот» и она молча исчезнет
       (регрессия K-1123). Пустая ловушка + hidden=false = заявка доставляется. */
    add(payload.honeypot === '' && payload.honeypot_hidden === false,
      'А8 ловушка пуста; офскрин-ловушка не помечена «скрытой» (иначе теряются живые заявки)',
      `honeypot='${payload.honeypot}', hidden=${payload.honeypot_hidden}`);

    form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 60));

    add(sent.length === 1, 'А9 «Отправить» даёт ровно один запрос', `${sent.length}`);
    add(/\/leads$/.test(sent[0]?.url ?? ''), 'А10 запрос на /leads воркера', sent[0]?.url ?? '—');
    add(sent[0]?.body?.template === undefined, 'А11 в теле нет блока template', 'ok');
    const text = doc.body.textContent;
    add(text.includes('K-1123-0001'), 'А12 человек видит номер заявки', 'K-1123-0001');
    /* В разметке audit.html нет data-lead-success, поэтому клиент не показывает
       статический .form-success, а заменяет форму своим блоком .lead-success. */
    const holder = doc.querySelector('.lead-success');
    add(Boolean(holder) && !doc.getElementById('lead-audit'),
      'А13 форма заменена подтверждением (статический .form-success не используется)',
      holder ? 'блок .lead-success на месте' : 'подтверждения НЕТ');
    add(doc.querySelectorAll('[data-lead-error], .lead-error').length === 0, 'А14 ошибок на экране нет', 'ok');
  } finally {
    restore();
  }
}

/* ==================== Маршрут Б: каталог → бесплатный DOCX ==================== */

{
  const { doc, restore } = mount('shablony.html');
  try {
    const cards = [...doc.querySelectorAll('article.template-tile')];
    add(cards.length === 64, 'Б1 в каталоге 64 карточки', `${cards.length}`);

    const free = cards.filter((c) => c.getAttribute('data-free') === '1');
    out.freeCards = free.length;
    add(free.length === 20, 'Б2 бесплатных карточек 20', `${free.length}`);

    let withLink = 0;
    for (const card of free) {
      const a = card.querySelector('a.template-download[href]');
      if (!a) continue;
      withLink += 1;
      if (/^https:\/\/drive\.google\.com\//.test(a.getAttribute('href'))) {
        out.docxCards.push({
          num: card.id.replace(/^s/, ''),
          anchor: `${BASE}/shablony.html#${card.id}`,
          title: card.querySelector('h3')?.textContent?.trim() ?? '',
          href: a.getAttribute('href'),
          target: a.getAttribute('target'),
          label: a.textContent.replace(/\s+/g, ' ').trim(),
        });
      }
    }
    add(withLink === 20, 'Б3 у всех бесплатных есть прямая ссылка на DOCX', `${withLink} из ${free.length}`);
    add(out.docxCards.length === 20, 'Б4 все ссылки абсолютные и на https:', `${out.docxCards.length}`);

    /* Платные: ссылки на файл быть не должно — иначе платный шаблон утекает. */
    const paid = cards.filter((c) => c.getAttribute('data-free') !== '1');
    out.paidWithLink = paid.filter((c) => /drive\.google\.com|\.docx?["']|\.pdf["']/i.test(c.innerHTML)).length;
    add(out.paidWithLink === 0, 'Б5 у платных карточек нет прямых ссылок на файл', `${paid.length} карточек, утечек ${out.paidWithLink}`);

    const first = out.docxCards[0];
    add(Boolean(first), 'Б6 карточка № 01 доступна по якорю #s01', first?.anchor ?? '—');
    add(first?.target === '_blank', 'Б7 файл открывается в новой вкладке', String(first?.target));
    add(/скачать\s*docx/i.test(first?.label ?? ''), 'Б8 подпись кнопки понятна', first?.label ?? '—');

    /* Скачивание не должно перехватываться окном заявки. */
    const linkEl = doc.querySelector(`#${first.num ? 's' + first.num : 's01'} a.template-download`);
    add(!linkEl?.hasAttribute('data-open-template'), 'Б9 скачивание не подменяется формой заявки', 'ok');

    add(doc.getElementById('template-search') !== null, 'Б10 поиск по каталогу есть', 'ok');
    const activeAccess = doc.querySelector('[data-access][aria-pressed="true"]')?.getAttribute('data-access');
    add(activeAccess === 'all', 'Б11 по умолчанию выбран фильтр «Все» (бесплатные видны сразу)', String(activeAccess));
    add(doc.querySelector('[data-access="free"]') !== null, 'Б12 фильтр «Бесплатные» на месте', 'ok');
  } finally {
    restore();
  }
}

/* ==================== Телефон: нормализация и маска ==================== */

for (const raw of ['+7 (961) 302-21-12', '8 961 302 21 12', '9613022112', '8 (961) 302-21-12']) {
  add(normalizePhone(raw) === '+79613022112', `Т1 «${raw}» → +79613022112`, normalizePhone(raw));
}

/* ==================== Сбои сети: что видит человек ==================== */

async function failure(name, fetchImpl, waitMs = 1500) {
  const { doc, win, restore } = mount('audit.html');
  globalThis.fetch = fetchImpl;
  try {
    wireLeadForms({ mask: true });
    const form = doc.getElementById('lead-audit');
    form.querySelector('[name="name"]').value = 'Пётр Иванов';
    form.querySelector('[name="phone"]').value = '+7 (961) 302-21-12';
    form.querySelector('[name="comment"]').value = 'Нужен аудит';
    form.querySelector('[name="consent"]').checked = true;
    form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, waitMs));
    const box = [...doc.querySelectorAll('[data-lead-error], .lead-error')].find((el) => !el.hasAttribute('hidden'));
    add(
      Boolean(box?.textContent?.includes('302-21-12')),
      name,
      (box?.textContent ?? 'СООБЩЕНИЯ НЕТ').trim().slice(0, 120),
    );
    add(form.querySelector('[name="comment"]').value === 'Нужен аудит', `${name}: введённое не потеряно`, 'ok');
  } finally {
    restore();
  }
}

await failure('С1 ответ 500 → человек видит телефон и «не получилось»', async () =>
  OK_JSON({ error: 'internal' }, 500));
await failure('С2 обрыв сети → человек видит телефон и «(сеть)»', async () => {
  throw new TypeError('Failed to fetch');
});
/* Таймаут: fetch обязан уважать signal, как настоящий браузерный. */
await failure('С3 молчание 12 с → «таймаут, при повторе возможен дубль»', (url, init) =>
  new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    });
  }), 13_500);

/* ==================== Итог ==================== */

out.notes = [
  'Тап-цели, клавиатура, safe-area и переносы на телефоне не проверены: браузера в песочнице нет, CSS в jsdom не раскладывается.',
  'Реальное скачивание DOCX с Google Drive этим прогоном не проверяется — только существование файла и доступ по ссылке через Drive API.',
  'Отправки на бой не было: fetch подменён, тестовых заявок не создаём.',
];

const failed = out.checks.filter((c) => !c.ok);
console.log(JSON.stringify(out, null, 2));
console.log(`\nИТОГ: ${out.checks.length - failed.length}/${out.checks.length} проверок пройдено`);
if (failed.length) console.log('НЕ ПРОШЛИ:\n' + failed.map((f) => ` - ${f.name}: ${f.detail}`).join('\n'));
writeFileSync(resolve(import.meta.dirname, 'phone-route-report.json'), JSON.stringify(out, null, 2));
process.exit(failed.length ? 1 : 0);
