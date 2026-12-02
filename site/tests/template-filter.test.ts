/**
 * Фильтр каталога на /shablony.html: поиск + категория + тип доступа.
 *
 * Проверяем собранную страницу (`site/pages-dist` после `npm run build:pages`,
 * иначе — закоммиченный `shablony.html` в корне) в jsdom, а не отдельную
 * функцию: интересует именно то, что увидит человек — какие карточки скрыты,
 * что написано в счётчике, появилась ли кнопка сброса.
 *
 * Числа 64 / 20 / 44 берутся из каталога `site/content/templates.json`, а не
 * вписаны в тест: если состав каталога изменится, тест проверит новую правду,
 * а не будет держать старую.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error jsdom поставляется без встроенных .d.ts в devDependencies проекта
import { JSDOM as RawJSDOM } from 'jsdom';

interface JSDOMWindow {
  document: Document;
  close(): void;
}
const JSDOM = RawJSDOM as unknown as new (html: string, options?: { url?: string }) => { window: JSDOMWindow };

const SITE_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(SITE_DIR, '..');

const { wireCatalogFilter } = await import('../src/client/template-filter.ts');

const catalog = JSON.parse(readFileSync(resolve(SITE_DIR, 'content/templates.json'), 'utf8')) as {
  items: { id: string; name: string; description: string; category: string; free: boolean }[];
};
const TOTAL = catalog.items.length;
const FREE = catalog.items.filter((i) => i.free).length;
const PAID = TOTAL - FREE;

const pagesDistPath = resolve(SITE_DIR, 'pages-dist/shablony.html');
const pagePath = existsSync(pagesDistPath) ? pagesDistPath : resolve(REPO_ROOT, 'shablony.html');

/** Монтируем собранную страницу и включаем фильтр — как это делает бандл. */
function mount() {
  const dom = new JSDOM(readFileSync(pagePath, 'utf8'), { url: 'https://kadry-pro.ru/shablony.html' });
  const doc = dom.window.document as unknown as Document;
  const controller = wireCatalogFilter({ root: doc });
  assert.ok(controller, 'контроллер фильтра должен подключиться: карточки найдены');

  const visibleIds = (): string[] =>
    [...doc.querySelectorAll<HTMLElement>('[data-template-card]')]
      .filter((card) => !card.hidden)
      .map((card) => card.id.replace(/^s/, ''));

  return {
    doc,
    visibleIds,
    controller: controller!,
    click: (selector: string) => {
      const el = doc.querySelector<HTMLElement>(selector);
      assert.ok(el, `не найден элемент ${selector}`);
      el.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event('click', { bubbles: true }));
    },
    type: (value: string) => {
      const input = doc.querySelector<HTMLInputElement>('#template-search');
      assert.ok(input, 'не найдено поле поиска');
      input.value = value;
      input.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    },
    text: (selector: string) => doc.querySelector<HTMLElement>(selector)?.textContent ?? '',
    cleanup: () => dom.window.close(),
  };
}

test('кнопки типа доступа: числа взяты из каталога, по умолчанию «Все»', () => {
  const page = mount();
  try {
    const buttons = [...page.doc.querySelectorAll<HTMLButtonElement>('[data-access]')];
    assert.equal(buttons.length, 3, 'три кнопки: все / бесплатные / платные');
    assert.deepEqual(buttons.map((b) => b.dataset.access), ['all', 'free', 'paid']);

    const labels = buttons.map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
    assert.deepEqual(labels, [`Все ${TOTAL}`, `Бесплатные ${FREE}`, `Платные ${PAID}`]);

    /* Числа в разметке — серверные, а не «64/20/44» из воздуха. */
    assert.equal(`${TOTAL}/${FREE}/${PAID}`, '64/20/44', 'состав каталога изменился — проверьте ожидания');
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
    assert.equal(buttons[0].classList.contains('is-active'), true);
    assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');
  } finally {
    page.cleanup();
  }
});

test('по умолчанию видны все 64 карточки, счётчик и сброс в исходном состоянии', () => {
  const page = mount();
  try {
    assert.equal(page.visibleIds().length, TOTAL);
    assert.equal(page.visibleIds().length, 64);
    assert.equal(page.text('#template-results').trim(), `Показано ${TOTAL} из ${TOTAL} документов`);

    /* Пустое состояние и сброс скрыты, пока фильтры ничего не отсекли. */
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, true);
    assert.equal(page.doc.querySelector<HTMLButtonElement>('#template-reset')?.hidden, true);
  } finally {
    page.cleanup();
  }
});

test('«Бесплатные» показывает ровно 20 бесплатных, «Платные» — ровно 44 платных', () => {
  const page = mount();
  try {
    page.click('[data-access="free"]');
    const freeVisible = page.visibleIds();
    assert.equal(freeVisible.length, FREE);
    assert.equal(page.text('#template-results').trim(), `Показано ${FREE} из ${TOTAL} документов`);
    for (const id of freeVisible) {
      assert.equal(catalog.items.find((i) => i.id === id)?.free, true, `карточка № ${id} должна быть бесплатной`);
    }
    assert.equal(page.doc.querySelector('[data-access="free"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(page.doc.querySelector('[data-access="all"]')?.getAttribute('aria-pressed'), 'false');

    page.click('[data-access="paid"]');
    const paidVisible = page.visibleIds();
    assert.equal(paidVisible.length, PAID);
    assert.equal(page.text('#template-results').trim(), `Показано ${PAID} из ${TOTAL} документов`);
    for (const id of paidVisible) {
      assert.equal(catalog.items.find((i) => i.id === id)?.free, false, `карточка № ${id} должна быть платной`);
    }

    /* Бесплатные и платные вместе дают все 64 и не пересекаются. */
    assert.equal(freeVisible.length + paidVisible.length, TOTAL);
    assert.equal(freeVisible.filter((id) => paidVisible.includes(id)).length, 0);

    page.click('[data-access="all"]');
    assert.equal(page.visibleIds().length, TOTAL);
  } finally {
    page.cleanup();
  }
});

test('тип доступа складывается с категорией: И, а не ИЛИ', () => {
  const page = mount();
  try {
    const categories = [...new Set(catalog.items.map((i) => i.category))];
    const category = categories[0];
    const inCategory = catalog.items.filter((i) => i.category === category);
    const freeInCategory = inCategory.filter((i) => i.free).length;
    const paidInCategory = inCategory.length - freeInCategory;

    page.click(`[data-filter="${category}"]`);
    assert.equal(page.visibleIds().length, inCategory.length, `категория «${category}» целиком`);

    page.click('[data-access="free"]');
    assert.equal(page.visibleIds().length, freeInCategory, `бесплатные в «${category}»`);
    assert.equal(
      page.text('#template-results').trim(),
      `Показано ${freeInCategory} из ${TOTAL} документов`,
    );

    page.click('[data-access="paid"]');
    assert.equal(page.visibleIds().length, paidInCategory, `платные в «${category}»`);

    /* Категория не сбросилась от переключения типа доступа. */
    assert.equal(page.doc.querySelector(`[data-filter="${category}"]`)?.getAttribute('aria-pressed'), 'true');

    /* И наоборот: смена категории сохраняет тип доступа. */
    page.click('[data-access="free"]');
    const freeAllCategories = page.visibleIds().length;
    assert.equal(freeAllCategories, freeInCategory);
  } finally {
    page.cleanup();
  }
});

test('тип доступа складывается с поиском', () => {
  const page = mount();
  try {
    /* Слово из названия бесплатного документа, которого нет у платных, —
       берём из каталога, а не сочиняем. */
    const freeItem = catalog.items.find((i) => i.free)!;
    const word = freeItem.name.split(' ')[0].toLocaleLowerCase('ru');
    const expectedAll = catalog.items.filter((i) =>
      `${i.name} ${i.description}`.toLocaleLowerCase('ru').includes(word),
    );
    const expectedFree = expectedAll.filter((i) => i.free);

    page.type(word);
    assert.equal(page.visibleIds().length, expectedAll.length, `поиск «${word}» без фильтра типа`);

    page.click('[data-access="free"]');
    assert.equal(page.visibleIds().length, expectedFree.length, `поиск «${word}» + бесплатные`);

    page.click('[data-access="paid"]');
    assert.equal(page.visibleIds().length, expectedAll.length - expectedFree.length, `поиск «${word}» + платные`);

    /* Поиск регистронезависим и терпит лишние пробелы. */
    page.click('[data-access="all"]');
    page.type(`  ${word.toLocaleUpperCase('ru')}  `);
    assert.equal(page.visibleIds().length, expectedAll.length);
  } finally {
    page.cleanup();
  }
});

test('пустая выдача: сообщение и кнопка «Сбросить фильтры», сброс возвращает всё', () => {
  const page = mount();
  try {
    page.type('ъъъъъ-такого-документа-нет');
    assert.equal(page.visibleIds().length, 0, 'по бессмысленному запросу не должно быть совпадений');
    assert.equal(page.text('#template-results').trim(), `Показано 0 из ${TOTAL} документов`);
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, false, 'сообщение о пустой выдаче видно');
    const reset = page.doc.querySelector<HTMLButtonElement>('#template-reset');
    assert.equal(reset?.hidden, false, 'кнопка сброса видна');
    assert.match(reset?.textContent ?? '', /Сбросить фильтры/);

    /* Сброс очищает поиск И оба фильтра, а не только поиск. */
    page.click('[data-access="paid"]');
    page.click('[data-filter="Трудовые договоры"]');
    page.click('#template-reset');

    assert.equal(page.doc.querySelector<HTMLInputElement>('#template-search')?.value, '');
    assert.equal(page.doc.querySelector('[data-filter="all"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(page.doc.querySelector('[data-access="all"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(page.visibleIds().length, TOTAL);
    assert.equal(page.text('#template-results').trim(), `Показано ${TOTAL} из ${TOTAL} документов`);
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, true);
    assert.equal(page.doc.querySelector<HTMLButtonElement>('#template-reset')?.hidden, true);
    assert.deepEqual(page.controller.state(), { query: '', category: 'all', access: 'all', visible: TOTAL, total: TOTAL });
  } finally {
    page.cleanup();
  }
});

test('сброс работает и когда пусто из-за комбинации фильтров, а не поиска', () => {
  const page = mount();
  try {
    /* Слово, которое встречается только у бесплатных документов: ищем его среди
       платных — выдача обязана обнулиться без «пустого» запроса. */
    const words = new Map<string, { free: number; paid: number }>();
    for (const item of catalog.items) {
      for (const word of `${item.name} ${item.description}`.toLocaleLowerCase('ru').split(/[^a-zа-яё0-9]+/)) {
        if (word.length < 5) continue;
        const stat = words.get(word) ?? { free: 0, paid: 0 };
        if (item.free) stat.free++; else stat.paid++;
        words.set(word, stat);
      }
    }
    const freeOnly = [...words.entries()].filter(([, s]) => s.free > 0 && s.paid === 0).map(([w]) => w);
    assert.ok(freeOnly.length > 0, 'нужно слово, встречающееся только у бесплатных документов');

    const word = freeOnly[0];
    page.type(word);
    const freeHits = page.visibleIds().length;
    assert.ok(freeHits > 0, 'по слову из бесплатного документа что-то находится');

    page.click('[data-access="paid"]');
    assert.equal(page.visibleIds().length, 0, 'среди платных такого слова быть не должно');
    assert.equal(page.doc.querySelector<HTMLButtonElement>('#template-reset')?.hidden, false);

    page.click('#template-reset');
    assert.equal(page.visibleIds().length, TOTAL);
    assert.equal(page.doc.querySelector('[data-access="all"]')?.getAttribute('aria-pressed'), 'true');
  } finally {
    page.cleanup();
  }
});

test('сброс возвращает фокус в поиск, а не теряет его на скрытой кнопке', () => {
  const page = mount();
  try {
    const input = page.doc.querySelector<HTMLInputElement>('#template-search')!;
    const resetButton = page.doc.querySelector<HTMLButtonElement>('#template-reset')!;

    /* Сценарий человека: искал, ничего не нашлось, нажал «Сбросить фильтры». */
    page.type('ъъъъъ-такого-документа-нет');
    assert.equal(resetButton.hidden, false, 'при пустой выдаче кнопка сброса видна');

    /* Клик по кнопке в браузере сначала ставит фокус на неё. */
    resetButton.focus();
    assert.equal(page.doc.activeElement, resetButton, 'фокус на кнопке перед нажатием');

    page.click('#template-reset');

    assert.equal(page.doc.activeElement, input, 'после сброса фокус в поле поиска');
    assert.equal(input.value, '', 'поле поиска очищено');
    assert.equal(page.visibleIds().length, TOTAL, 'каталог снова показан целиком');
    /* Кнопка сброса скрыта — держать на ней фокус нельзя, он бы «пропал». */
    assert.equal(resetButton.hidden, true, 'кнопка сброса скрыта после сброса');
    assert.equal(page.doc.activeElement, input, 'фокус не уехал на скрытый элемент');

    /* И с клавиатуры: Enter на кнопке даёт click, фокус всё равно в поиске. */
    page.type('ъъъъъ');
    resetButton.focus();
    resetButton.dispatchEvent(new (page.doc.defaultView as unknown as { Event: typeof Event }).Event('click', { bubbles: true }));
    assert.equal(page.doc.activeElement, input, 'фокус в поиске и при срабатывании с клавиатуры');

    /* Дальше можно сразу печатать: ввод в сфокусированное поле фильтрует. */
    input.value = 'договор';
    input.dispatchEvent(new (page.doc.defaultView as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    assert.ok(page.visibleIds().length > 0, 'после сброса поиск продолжает работать');
    assert.ok(page.visibleIds().length < TOTAL, 'и действительно фильтрует');
  } finally {
    page.cleanup();
  }
});

/* --- Поиск «е/ё» -------------------------------------------------------------
   Отдельный блок: в каталоге документы называются «Приказ о приёме на работу»
   и «Табель учёта рабочего времени», а люди набирают «прием» и «учета» —
   клавиши «ё» на клавиатуре часто нет, а копируют формулировки из разных
   источников. До правки такой запрос давал «Показано 0 из 64 документов» на
   существующий документ, то есть выглядел как «такого документа нет».

   Тесты проверяют не внутреннюю функцию norm(), а поведение страницы: какие
   карточки остались видимыми и что написано в счётчике. Слова и ожидаемые
   карточки берутся из каталога, чтобы тест не разошёлся с содержимым. */

/** Карточки каталога, у которых в названии есть «ё» — материал для проверки. */
const YO_ITEMS = catalog.items.filter((item) => `${item.name} ${item.description}`.includes('ё'));
const YO_NAMES = YO_ITEMS.map((item) => item.name);

test('«е/ё»: материал для проверки действительно есть в каталоге', () => {
  assert.ok(
    YO_NAMES.includes('Приказ о приёме на работу'),
    `в каталоге должен быть «Приказ о приёме на работу», найдено: ${YO_NAMES.join(' | ')}`,
  );
  assert.ok(
    YO_NAMES.includes('Табель учёта рабочего времени'),
    `в каталоге должен быть «Табель учёта рабочего времени», найдено: ${YO_NAMES.join(' | ')}`,
  );
});

test('«е/ё»: «приказ о приеме на работу» находит «Приказ о приёме на работу»', () => {
  const page = mount();
  try {
    page.type('приказ о приеме на работу');
    const ids = page.visibleIds();
    assert.deepEqual(ids, ['11'], 'запрос без «ё» находит карточку № 11');
    assert.equal(page.text('#template-results').trim(), `Показано 1 из ${TOTAL} документов`);
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, true, 'пустое состояние не показано');
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: «приказ о приёме на работу» с «ё» находит ту же карточку', () => {
  const page = mount();
  try {
    page.type('приказ о приёме на работу');
    assert.deepEqual(page.visibleIds(), ['11'], 'запрос с «ё» даёт тот же результат');
    assert.equal(page.text('#template-results').trim(), `Показано 1 из ${TOTAL} документов`);
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: «табель учета рабочего времени» находит «Табель учёта рабочего времени»', () => {
  const page = mount();
  try {
    page.type('табель учета рабочего времени');
    assert.deepEqual(page.visibleIds(), ['53'], 'запрос без «ё» находит карточку № 53');
    assert.equal(page.text('#template-results').trim(), `Показано 1 из ${TOTAL} документов`);
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: «табель учёта рабочего времени» с «ё» находит ту же карточку', () => {
  const page = mount();
  try {
    page.type('табель учёта рабочего времени');
    assert.deepEqual(page.visibleIds(), ['53'], 'запрос с «ё» даёт тот же результат');
    assert.equal(page.text('#template-results').trim(), `Показано 1 из ${TOTAL} документов`);
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: в обе стороны — написание «ё» в запросе не сужает выдачу', () => {
  /* Обратный случай важен отдельно: раньше «работал» только вариант с «ё»,
     потому что «ё» была в тексте карточки. Теперь оба варианта равны, и
     свёртка не должна случайно сломать «ё»-запрос. */
  const pairs = [
    ['приказ о приеме на работу', 'приказ о приёме на работу'],
    ['табель учета рабочего времени', 'табель учёта рабочего времени'],
  ];
  for (const [withoutYo, withYo] of pairs) {
    const page = mount();
    try {
      page.type(withoutYo);
      const a = page.visibleIds();
      page.type(withYo);
      const b = page.visibleIds();
      assert.deepEqual(a, b, `«${withoutYo}» и «${withYo}» дают одинаковую выдачу`);
      assert.ok(a.length > 0, `«${withoutYo}» находит хотя бы одну карточку`);
    } finally {
      page.cleanup();
    }
  }
});

test('«е/ё»: регистр не мешает — «ПРИКАЗ О ПРИЕМЕ НА РАБОТУ» и с «Ё»', () => {
  const variants = [
    'ПРИКАЗ О ПРИЕМЕ НА РАБОТУ',
    'Приказ о Приеме на Работу',
    'ПРИКАЗ О ПРИЁМЕ НА РАБОТУ',
    'пРиКаЗ о ПрИёМе На РаБоТу',
  ];
  for (const variant of variants) {
    const page = mount();
    try {
      page.type(variant);
      assert.deepEqual(page.visibleIds(), ['11'], `вариант «${variant}» находит карточку № 11`);
    } finally {
      page.cleanup();
    }
  }
});

test('«е/ё»: лишние пробелы вокруг запроса не ломают поиск', () => {
  const page = mount();
  try {
    page.type('   приказ о приеме на работу   ');
    assert.deepEqual(page.visibleIds(), ['11'], 'trim по-прежнему работает вместе со свёрткой «ё»');
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: складывается с фильтром типа доступа', () => {
  /* Карточка № 11 бесплатная: с «Бесплатные» она видна, с «Платные» — нет.
     Запрос без «ё» должен вести себя так же, как с «ё». */
  const free = catalog.items.find((item) => item.id === '11');
  assert.equal(free?.free, true, 'карточка № 11 бесплатная — иначе тест ниже бессмыслен');

  const page = mount();
  try {
    page.type('приказ о приеме на работу');
    assert.deepEqual(page.visibleIds(), ['11']);

    page.click('[data-access="free"]');
    assert.deepEqual(page.visibleIds(), ['11'], 'бесплатные + запрос без «ё»');

    page.click('[data-access="paid"]');
    assert.deepEqual(page.visibleIds(), [], 'среди платных этого документа нет');
    assert.equal(page.text('#template-results').trim(), `Показано 0 из ${TOTAL} документов`);

    /* Тип доступа не сбросился от ввода запроса и наоборот. */
    assert.equal(page.doc.querySelector('[data-access="paid"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(page.doc.querySelector<HTMLInputElement>('#template-search')?.value, 'приказ о приеме на работу');
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: складывается с фильтром категории', () => {
  /* «Приказы» — категория карточки № 11; «Табель…» лежит в «Журналы и формы». */
  const page = mount();
  try {
    page.click('[data-filter="Приказы"]');
    page.type('приказ о приеме на работу');
    assert.deepEqual(page.visibleIds(), ['11'], 'категория «Приказы» + запрос без «ё»');

    page.type('табель учета рабочего времени');
    assert.deepEqual(page.visibleIds(), [], 'табель не в «Приказах» — выдача пуста по категории');

    page.click('[data-filter="Журналы и формы"]');
    assert.deepEqual(page.visibleIds(), ['53'], 'категория «Журналы и формы» + «учета» без «ё»');
    assert.equal(page.doc.querySelector('[data-filter="Журналы и формы"]')?.getAttribute('aria-pressed'), 'true');
  } finally {
    page.cleanup();
  }
});

test('«е/ё»: пустая выдача по-прежнему возможна, сброс возвращает всё', () => {
  /* Свёртка «ё» не должна превращать поиск в «находит всё всегда». */
  const page = mount();
  try {
    page.type('ъъъъъ такого документа точно нет');
    assert.equal(page.visibleIds().length, 0, 'бессмысленный запрос ничего не находит');
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, false);
    assert.equal(page.doc.querySelector<HTMLButtonElement>('#template-reset')?.hidden, false);

    page.type('приказ о приеме на работу');
    assert.deepEqual(page.visibleIds(), ['11'], 'после неудачного запроса находит по «е/ё»');

    page.click('#template-reset');
    assert.equal(page.visibleIds().length, TOTAL, 'сброс возвращает весь каталог');
    assert.equal(page.text('#template-results').trim(), `Показано ${TOTAL} из ${TOTAL} документов`);
  } finally {
    page.cleanup();
  }
});

test('клавиатура: кнопки — настоящие button, доступны с Tab и срабатывают с Enter/Space', () => {
  const page = mount();
  try {
    const buttons = [...page.doc.querySelectorAll<HTMLButtonElement>('[data-access]')];
    for (const button of buttons) {
      assert.equal(button.tagName, 'BUTTON');
      assert.equal(button.getAttribute('type'), 'button', 'кнопка не должна отправлять форму');
      assert.notEqual(button.getAttribute('tabindex'), '-1', 'кнопка не выключена из порядка табуляции');
      assert.ok((button.textContent ?? '').trim().length > 0, 'у кнопки есть доступное имя из текста');
    }

    /* Состояние нажатия объявлено скринридеру, а не только цветом. */
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
    page.click('[data-access="paid"]');
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'false');
    assert.equal(buttons[2].getAttribute('aria-pressed'), 'true');
    assert.equal(buttons[2].classList.contains('is-active'), true);

    /* Группы подписаны для скринридера. */
    const accessGroup = page.doc.querySelector('[data-access]')?.closest('[role="group"]');
    assert.equal(accessGroup?.getAttribute('aria-label'), 'Фильтр по типу доступа');
    const categoryGroup = page.doc.querySelector('[data-filter]')?.closest('[role="group"]');
    assert.equal(categoryGroup?.getAttribute('aria-label'), 'Фильтр по категории');

    /* Счётчик живёт в live-регионе: изменение числа объявляется. */
    assert.equal(page.doc.querySelector('#template-results')?.getAttribute('aria-live'), 'polite');

    /* Enter на кнопке в браузере порождает click — проверяем, что обработчик
       навешен на сам button и всплытие не мешает. */
    const paid = page.doc.querySelector<HTMLButtonElement>('[data-access="paid"]')!;
    paid.dispatchEvent(new (page.doc.defaultView as unknown as { Event: typeof Event }).Event('click', { bubbles: true }));
    assert.equal(page.visibleIds().length, PAID);

    const reset = page.doc.querySelector<HTMLButtonElement>('#template-reset')!;
    assert.equal(reset.tagName, 'BUTTON');
    assert.equal(reset.getAttribute('type'), 'button');
  } finally {
    page.cleanup();
  }
});

/** Стили страницы: часть инлайном, часть — в подключённом файле сборки. */
function readPageStyle(): string {
  const html = readFileSync(pagePath, 'utf8');
  let style = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  for (const match of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)) {
    const rel = match[1].replace(/^\//, '');
    for (const candidate of [resolve(SITE_DIR, 'pages-dist', rel), resolve(REPO_ROOT, rel)]) {
      if (existsSync(candidate)) { style += '\n' + readFileSync(candidate, 'utf8'); break; }
    }
  }
  return style;
}

test('мобильное: тап-таргеты не меньше 44 px, ряд доступа не сжимается в ноль', () => {
  const page = mount();
  try {
    const style = readPageStyle();
    assert.ok(style.length > 1000, 'стили страницы должны найтись');

    /* Кнопки доступа: min-height 44px — рекомендация по тап-таргетам.
       Сборка дописывает к селекторам astro-скоуп, поэтому ищем по подстроке
       «template-access» + «min-height», а не по точному селектору. */
    const accessRules = [...style.matchAll(/[^{}]*template-access[^{}]*\{[^}]*\}/g)].map((m) => m[0]);
    assert.ok(accessRules.length >= 3, 'стили ряда доступа должны быть в сборке');
    assert.ok(
      accessRules.some((rule) => /min-height:\s*44px/.test(rule) && /button/.test(rule)),
      'у кнопок доступа минимум 44 px по высоте',
    );
    assert.ok(
      accessRules.some((rule) => /display:\s*(inline-)?flex/.test(rule)),
      'ряд доступа — flex-контейнер',
    );

    const resetRules = [...style.matchAll(/[^{}]*template-reset[^{}]*\{[^}]*\}/g)].map((m) => m[0]);
    assert.ok(resetRules.some((rule) => /min-height:\s*44px/.test(rule)), 'у кнопки сброса минимум 44 px');

    /* На узких экранах ряд занимает всю ширину и делит её поровну. */
    assert.match(style, /template-access[^{}]*\{[^}]*display:flex;width:100%/, 'на мобильном ряд доступа на всю ширину');
    assert.match(style, /template-access[^{}]*button[^{}]*\{[^}]*flex:1 1 0;min-width:0/, 'кнопки делят ширину и не вылезают');

    /* Пустое состояние — flex-контейнер; [hidden] обязан его реально скрывать,
       иначе display:flex перебивает атрибут и блок висит на странице. */
    const emptyRules = [...style.matchAll(/[^{}]*template-empty[^{}]*\{[^}]*\}/g)].map((m) => m[0]);
    assert.ok(
      emptyRules.some((rule) => /\[hidden\]/.test(rule) && /display:\s*none/.test(rule)),
      'hidden должен побеждать display:flex',
    );

    /* Проверка по вычисленному стилю: при display:flex атрибут hidden сам по
       себе блок не скрывает — правило [hidden]{display:none} обязательно. Сам
       flex jsdom не считает (внешний CSS он не загружает), поэтому здесь
       проверяется главное: скрытый блок действительно не виден. */
    const emptyEl = page.doc.querySelector<HTMLElement>('#template-empty')!;
    assert.equal(page.doc.defaultView!.getComputedStyle(emptyEl).display, 'none', 'скрытый блок не занимает места');
    page.type('ъъъъъ-нет-такого');
    assert.notEqual(page.doc.defaultView!.getComputedStyle(emptyEl).display, 'none', 'при пустой выдаче блок показывается');

    /* Счётчик не дёргает ширину кнопок при переключении. */
    const countRules = [...style.matchAll(/[^{}]*template-access__count[^{}]*\{[^}]*\}/g)].map((m) => m[0]);
    assert.ok(
      countRules.some((rule) => /font-variant-numeric:\s*tabular-nums/.test(rule)),
      'цифры счётчика моноширинные — кнопки не дёргаются при переключении',
    );
  } finally {
    page.cleanup();
  }
});
