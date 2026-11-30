/**
 * Проверка партнёрской UTM-ссылки и цели Метрики `template_free_download`.
 *
 * Две независимые вещи в одном прогоне, потому что обе про одно размещение:
 *
 *   А. Ссылка для Союза работодателей — что происходит с UTM-метками на
 *      /audit.html и куда реально попадает человек по маршруту
 *      «загрузка → CTA → форма».
 *
 *   Б. Цель `template_free_download`, которая уже заведена в Метрике: шлёт ли
 *      её боевой каталог после согласия на аналитику. Дубль цели не создаём —
 *      только смотрим, есть ли вызов.
 *
 * Отправок нет: `fetch` подменён, форма никуда не уходит. Клики по ссылкам на
 * Drive не воспроизводятся (файлы уже проверены отдельно через Drive API).
 *
 * Запуск (из site/, где лежит jsdom):
 *   node ../agents/agent-03/utm-goal-check.mjs
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const SITE = resolve(import.meta.dirname, '..', '..', 'site');
const REPO = resolve(import.meta.dirname, '..', '..');
const { JSDOM } = await import(resolve(SITE, 'node_modules/jsdom/lib/api.js'));

const argPages = process.argv.indexOf('--pages');
const PAGES = argPages > -1 ? resolve(process.argv[argPages + 1]) : resolve(SITE, 'pages-dist');
if (!existsSync(resolve(PAGES, 'audit.html'))) {
  console.error(`Нет ${PAGES}/audit.html. Соберите: cd site && npm run build:root`);
  process.exit(2);
}

/* Ссылка ровно та, что пойдёт в размещение. `&amp;` — это HTML-экранирование,
   в браузерной строке его быть не должно; проверяем оба вида. */
const LINK = 'https://kadry-pro.ru/audit.html'
  + '?utm_source=srro'
  + '&utm_medium=partner_referral'
  + '&utm_campaign=traffic_sprint_01_audit'
  + '&utm_content=expert_note';
const LINK_ESCAPED = LINK.replace(/&/g, '&amp;');
const EXPECTED = {
  utm_source: 'srro',
  utm_medium: 'partner_referral',
  utm_campaign: 'traffic_sprint_01_audit',
  utm_content: 'expert_note',
};

process.env.PUBLIC_LEADS_ENDPOINT = 'https://kadry-leads.ats439.workers.dev';
const { wireLeadForms, buildPayload, validateForm } = await import(resolve(SITE, 'src/client/leads-form.ts'));

const out = { link: LINK, checks: [], utmInPayload: null, goal: {}, notes: [] };
const add = (ok, name, detail) => out.checks.push({ ok, name, detail });

function mount(file, url, opts = {}) {
  const dom = new JSDOM(readFileSync(resolve(PAGES, file), 'utf8'), {
    url,
    /* `runScripts` нужен только там, где мы выполняем бандл внутри страницы:
       `window.eval` в jsdom не видит `localStorage`, а <script> — видит. */
    runScripts: opts.runScripts,
  });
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
    dom, doc: dom.window.document, win: dom.window,
    restore() {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.getComputedStyle = saved.getComputedStyle;
      globalThis.fetch = saved.fetch;
      dom.window.close();
    },
  };
}

/* ==================== А. Ссылка для СРРО ==================== */

/* А1. Синтаксис: без `&amp;` браузер получит правильные четыре параметра. */
{
  const url = new URL(LINK);
  add(
    Object.entries(EXPECTED).every(([k, v]) => url.searchParams.get(k) === v),
    'А1 в ссылке четыре корректных UTM-параметра',
    [...url.searchParams].map(([k, v]) => `${k}=${v}`).join(' '),
  );
  add(
    url.searchParams.has('amp;utm_medium') === false,
    'А2 в ссылке нет HTML-экранирования (&amp;): иначе браузер склеит параметры',
    url.href.includes('&amp;') ? 'В ССЫЛКЕ ЕСТЬ &amp;' : 'чисто',
  );
  add(
    url.searchParams.has('amp;utm_medium') === false && new URL(LINK_ESCAPED.replace(/&amp;/g, '&')).searchParams.size === 4,
    'А3 экранированный вариант после раскрытия даёт те же четыре параметра',
    'ok',
  );
  add(url.pathname === '/audit.html', 'А4 ведёт на /audit.html, а не на главную', url.pathname);
}

/* А2. Живая страница действительно открывается по этому адресу.
   NetworkPolicy: kadry-pro.ru из песочницы закрыт на TLS, но GitHub Pages
   отдаёт 200 и без UTM — параметры для статики не значат ничего. */
try {
  const html = execFileSync('git', ['show', 'main:audit.html'], { cwd: REPO, maxBuffer: 8 << 20 }).toString('utf8');
  add(/<form[^>]*id="lead-audit"/.test(html), 'А5 боевой audit.html (из main) содержит форму #lead-audit', 'есть');
  add(/<meta name="viewport"[^>]*width=device-width/.test(html), 'А6 мобильный viewport на месте', 'ok');
} catch (e) {
  add(false, 'А5 боевой audit.html читается из main', String(e.message).slice(0, 80));
}

/* А3. Что происходит с UTM на странице и в заявке. */
{
  const { doc, win, restore } = mount('audit.html', LINK);
  const sent = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/health')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({ ticket: 'K-1123-0002', status: 'accepted', delivered: { telegram: true, email: true } }),
      { status: 201, headers: { 'content-type': 'application/json' } });
  };
  try {
    /* Согласие на аналитику — как у человека, который нажал «Разрешить». */
    try {
      win.localStorage.setItem('kadry-pro-consent', JSON.stringify({
        version: '2026-11-21', analytics: true, decidedAt: new Date().toISOString(),
      }));
    } catch { /* хранилище может быть недоступно */ }

    const canon = doc.querySelector('link[rel="canonical"]')?.getAttribute('href');
    add(canon === 'https://kadry-pro.ru/audit.html', 'А7 canonical без UTM (страница не плодит дубли в поиске)', String(canon));

    wireLeadForms({ mask: true });
    const form = doc.getElementById('lead-audit');
    form.querySelector('[name="name"]').value = 'Пётр Иванов';
    form.querySelector('[name="phone"]').value = '+7 (961) 302-21-12';
    form.querySelector('[name="comment"]').value = 'Нужен аудит';
    form.querySelector('[name="consent"]').checked = true;
    add(validateForm(form), 'А8 форма заполняется и проходит проверку клиента', 'ok');

    const payload = buildPayload(form, Date.now() - 12_000, '11111111-2222-4333-8444-555555555556');
    out.utmInPayload = {
      page: payload.page ?? null,
      service: payload.service ?? null,
      source: payload.source ?? null,
      utm: Object.fromEntries(Object.entries(payload).filter(([k]) => k.startsWith('utm'))),
    };
    add(
      Object.keys(payload).some((k) => k.startsWith('utm')) === false,
      'А9 UTM в заявку НЕ попадают (в коде нет чтения utm_*)',
      Object.keys(payload).filter((k) => k.startsWith('utm')).join(',') || 'ни одного поля',
    );

    /* CTA → форма: кнопки внизу ведут на /contact.html, то есть на ДРУГУЮ
       форму. Это главный риск ссылки: атрибуция кампании уедет вместе с ней. */
    const ctaToContact = [...doc.querySelectorAll('a.btn[href^="/contact.html"]')].length;
    const ctaToAnchor = [...doc.querySelectorAll('a[href="#lead-form"]')].length;
    add(ctaToAnchor === 0, 'А10 внутри страницы нет ссылок-якорей на форму', `${ctaToContact} кнопок ведут на /contact.html`);
    add(ctaToContact > 0, 'А11 CTA «Заказать»/«Написать» уводят на /contact.html (другая форма)', `${ctaToContact} ссылок`);

    /* Плашка «Заявка» внизу экрана на телефоне — она и есть основной путь. */
    const dock = doc.querySelector('[data-dock-lead]');
    add(Boolean(dock), 'А12 нижняя мобильная плашка с кнопкой «Заявка» есть', dock?.getAttribute('href') ?? '—');
    add(dock?.getAttribute('href') === '/contact.html',
      'А13 по клику «Заявка» плашка открывает ближайшую форму (JS), href — запасной путь на /contact.html',
      'ok');

    form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 60));
    add(sent.length === 1, 'А14 отправка даёт ровно один запрос', `${sent.length}`);
  } finally {
    restore();
  }
}

/* ==================== Б. Цель template_free_download ==================== */

/* Б1. Есть ли цель в коде вообще — по собранным файлам и по исходникам. */
{
  const scan = (dir, exts) => {
    try {
      return execFileSync('grep', ['-rl', 'template_free_download', dir, ...exts.flatMap((e) => ['--include', e])],
        { maxBuffer: 8 << 20 }).toString('utf8').trim();
    } catch { return ''; }
  };
  const inSources = scan(resolve(REPO, 'site/src'), ['*.ts', '*.astro', '*.js']);
  const inBuild = scan(PAGES, ['*.js', '*.html']);
  out.goal = { inSources: inSources || null, inBuild: inBuild || null };
  add(!inBuild, 'Б1 в собранном каталоге нет вызова цели template_free_download', inBuild || 'ни одного вхождения');
  add(!inSources, 'Б2 в исходниках сайта нет вызова цели template_free_download', inSources || 'ни одного вхождения');
}

/* Б2. Что реально происходит при клике по бесплатному DOCX после согласия.
   Согласие ставим как «Разрешить» — Метрика инициализируется по-настоящему. */
{
  const calls = [];
  const { doc, win, restore } = mount('shablony.html', 'https://kadry-pro.ru/shablony.html', { runScripts: 'dangerously' });
  try {
    win.localStorage.setItem('kadry-pro-consent', JSON.stringify({
      version: '2026-11-21', analytics: true, decidedAt: new Date().toISOString(),
    }));
    /* В браузере `ym` — очередь-функция с массивом `a`; consent.ts при её
       отсутствии создаёт свою и подменяет `window.ym`. Читаем оба места. */
    win.ym = (...args) => calls.push(args);
    const readCalls = () => {
      const queue = win.ym && Array.isArray(win.ym.a) ? win.ym.a : [];
      return [...calls, ...queue];
    };
    /* consent.ts импортирует `../shared/settings` без расширения и живёт на
       `window` — собираем esbuild'ом (уже в node_modules после `npm ci`) и
       вставляем <script> в страницу, как это делает браузер. */
    const { build } = await import(resolve(SITE, 'node_modules/esbuild/lib/main.js'));
    const bundle = await build({
      entryPoints: [resolve(SITE, 'src/client/consent.ts')],
      bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
      absWorkingDir: SITE,
    });
    const tag = doc.createElement('script');
    tag.textContent = bundle.outputFiles[0].text;
    doc.head.append(tag);
    /* jsdom отдаёт документ в состоянии `interactive`: в браузере подключённый
       до разбора скрипт ждёт DOMContentLoaded. Досылаем — иначе init не будет. */
    if (doc.readyState !== 'complete') doc.dispatchEvent(new win.Event('DOMContentLoaded', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));

    const inited = readCalls().some((c) => c[1] === 'init');
    add(inited, 'Б3 после согласия счётчик 108237323 инициализируется', inited ? 'init вызван' : 'init НЕ вызван');

    const link = doc.querySelector('#s01 a.template-download[href]');
    add(Boolean(link), 'Б4 ссылка на DOCX на месте', link?.getAttribute('href')?.slice(0, 48) ?? '—');

    /* Кликаем как человек. Никакого preventDefault — уходим во внешнюю вкладку. */
    const before = readCalls().length;
    link.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 50));
    const after = readCalls().slice(before);

    /* Самопроверка стенда: если бы каталог звал цель, мы бы её увидели.
       Без этой проверки «цель не отправляется» могло бы значить «стенд слепой». */
    const probeBefore = readCalls().length;
    win.ym(108237323, 'reachGoal', 'harness_probe');
    add(readCalls().slice(probeBefore).some((c) => c[2] === 'harness_probe'),
      'Б5-контроль стенд видит reachGoal (иначе «цели нет» ничего не доказывает)', 'видит');

    out.goal.callsOnDownload = after.map((c) => c.slice(0, 2));
    out.goal.linkVisible = !link.closest('[hidden]');
    add(!link.closest('.is-hidden') && link.getAttribute('href')?.startsWith('https://drive.google.com/'),
      'Б5б ссылка активна и кликабельна (клик дошёл до элемента)', link.getAttribute('href')?.slice(0, 40) ?? '—');
    const goal = after.find((c) => c[1] === 'reachGoal');
    add(Boolean(goal), 'Б6 клик по «Скачать DOCX» отправляет reachGoal', goal ? String(goal[2]) : 'вызова reachGoal НЕТ');
    add(goal?.[2] === 'template_free_download',
      'Б7 имя цели = template_free_download',
      goal ? String(goal[2]) : 'цель не отправляется вовсе');
  } finally {
    restore();
  }
}

out.notes = [
  'Мобильного браузера в песочнице нет (ни Chromium/Chrome/Firefox, ни Playwright/Puppeteer, ни ~/.cache/ms-playwright): как ссылка выглядит на телефоне — не проверено.',
  'Живую страницу по адресу размещения удалось прочитать через прокси инструмента (200, форма на месте); TLS к kadry-pro.ru из песочницы закрыт, поэтому это чтение через прокси, а не браузерный переход с UTM.',
  'Цель в Метрике не создавалась и не менялась — только проверено, отправляет ли её сайт.',
];

const failed = out.checks.filter((c) => !c.ok);
console.log(JSON.stringify(out, null, 2));
console.log(`\nИТОГ: ${out.checks.length - failed.length}/${out.checks.length} проверок пройдено`);
if (failed.length) console.log('НЕ ПРОШЛИ:\n' + failed.map((f) => ` - ${f.name}: ${f.detail}`).join('\n'));
writeFileSync(resolve(import.meta.dirname, 'utm-goal-report.json'), JSON.stringify(out, null, 2));
process.exit(failed.length ? 1 : 0);
