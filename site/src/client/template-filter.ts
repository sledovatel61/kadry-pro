/**
 * Фильтр каталога шаблонов на /shablony.html: поиск + категория + тип доступа.
 *
 * Почему отдельный модуль, а не инлайн `<script>` в странице. Фильтров теперь
 * три, они комбинируются, есть сброс и живой счётчик — это уже не пара строк,
 * и такую логику нужно тестировать на собранной странице, а не «посмотреть
 * глазами». Astro инлайнит `<script>` в бандл страницы, импортировать оттуда
 * нечего; модуль в `src/client` тестируется в jsdom как есть.
 *
 * Три фильтра работают одновременно (И, а не ИЛИ):
 *   - поиск по названию и описанию;
 *   - категория (ряд кнопок категорий);
 *   - тип доступа: все / бесплатные / платные (новый ряд кнопок под поиском).
 *
 * Счётчики на кнопках доступа приходят из разметки: их считает сервер по
 * каталогу (`site/content/templates.json`), поэтому числа не расходятся с
 * содержимым страницы и не дублируются в коде руками.
 */

export type AccessFilter = 'all' | 'free' | 'paid';

export interface CatalogFilterOptions {
  /** Контейнер страницы: document в браузере и в тестах. */
  root: ParentNode;
  /** Вызывается после каждого пересчёта — для внешнего кода (аналитика, тесты). */
  onChange?: (visible: number) => void;
}

export interface CatalogFilterController {
  /** Текущее состояние — для тестов и отладки. */
  state(): { query: string; category: string; access: AccessFilter; visible: number; total: number };
  /** Сброс: поиск очищается, оба фильтра возвращаются к «Все». */
  reset(): void;
  /** Пересчитать выдачу вручную (например, после правки DOM). */
  update(): void;
}

interface Card extends HTMLElement {
  /**
   * Кэш строки поиска: `data-title` (название + описание), прогнанный через
   * `norm()`. Сервер отдаёт `data-title` уже в нижнем регистре, но без свёртки
   * «ё» → «е», поэтому нормализация обязательна и здесь, а не только к запросу.
   */
  __haystack?: string;
}

/**
 * Нормализация строки поиска — ОДНА на запрос и на текст карточки.
 *
 * Зачем сворачивать «ё» в «е». Люди набирают «приказ о приеме на работу» и
 * «табель учета рабочего времени» на клавиатуре без отдельной клавиши «ё» и
 * копируют формулировки из документов, где написание тоже гуляет. В каталоге
 * при этом написано «приём», «учёта» — и поиск не находил ничего, показывая
 * «По этому запросу документы не найдены» на существующий документ. Это
 * выглядело как отсутствие документа, а не как разница в одной букве.
 *
 * `toLocaleLowerCase('ru')` меняет только регистр, «ё» он не трогает, поэтому
 * свёртка делается явно. Обратное преобразование («е» → «ё») намеренно НЕ
 * делается: оно бы склеивало разные слова, а «е» в русском встречается
 * несопоставимо чаще, чем «ё», — пострадали бы обычные запросы.
 *
 * Порядок важен: trim → регистр → свёртка. `toLocaleLowerCase('ru')` приводит
 * «Ё» к «ё», и только после этого замена ловит обе буквы одним правилом.
 */
const norm = (s: string): string => s.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');

export function wireCatalogFilter(options: CatalogFilterOptions): CatalogFilterController | null {
  const root = options.root;
  const cards = [...root.querySelectorAll<Card>('[data-template-card]')];
  const search = root.querySelector<HTMLInputElement>('#template-search');
  /* Кнопки категорий и кнопки доступа — разные группы, хотя выглядят похоже. */
  const categoryButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-filter]')];
  const accessButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-access]')];
  const results = root.querySelector<HTMLElement>('#template-results');
  const empty = root.querySelector<HTMLElement>('#template-empty');
  const resetButton = root.querySelector<HTMLButtonElement>('#template-reset');

  if (!cards.length) return null;

  let category = 'all';
  let access: AccessFilter = 'all';

  const press = (buttons: HTMLButtonElement[], active: HTMLButtonElement): void => {
    for (const button of buttons) {
      const isActive = button === active;
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    }
  };

  const currentCategoryButton = (): HTMLButtonElement | undefined =>
    categoryButtons.find((b) => (b.dataset.filter ?? 'all') === category);
  const currentAccessButton = (): HTMLButtonElement | undefined =>
    accessButtons.find((b) => (b.dataset.access ?? 'all') === access);

  function update(): void {
    const query = norm(search?.value ?? '');
    let visible = 0;

    for (const card of cards) {
      /* Текст карточки проходит ТУ ЖЕ нормализацию, что и запрос. Раньше здесь
         брался `data-title` как есть: сервер уже отдаёт его в нижнем регистре,
         но «ё» в нём оставалась, и запрос «учета» не совпадал с «учёта».
         Кэш считается один раз за жизнь страницы — norm() дешёвая, но карточек
         64, и пересчитывать их на каждое нажатие клавиши незачем. */
      if (card.__haystack === undefined) card.__haystack = norm(card.dataset.title ?? '');
      const byCategory = category === 'all' || card.dataset.category === category;
      /* data-free="1" ставится сервером из каталога, а не посчитан в браузере:
         цены и состав наборов остаются в одном месте. */
      const isFree = card.dataset.free === '1';
      const byAccess = access === 'all' || (access === 'free' ? isFree : !isFree);
      const byQuery = !query || (card.__haystack ?? '').includes(query);
      const matches = byCategory && byAccess && byQuery;
      card.hidden = !matches;
      if (matches) visible++;
    }

    if (results) {
      results.textContent = `Показано ${visible} из ${cards.length} документов`;
      /* Счётчик — live-регион, но при каждом нажатии он не должен читаться
         целиком: смысл объявления — только изменившееся число. */
      results.dataset.visible = String(visible);
    }
    if (empty) empty.hidden = visible !== 0;
    /* Кнопка сброса появляется только при пустой выдаче — в остальное время
       она не нужна и только занимает место на мобильном. */
    if (resetButton) resetButton.hidden = visible !== 0;

    options.onChange?.(visible);
  }

  function reset(): void {
    if (search) search.value = '';
    category = 'all';
    access = 'all';
    const allCategory = currentCategoryButton();
    if (allCategory) press(categoryButtons, allCategory);
    const allAccess = currentAccessButton();
    if (allAccess) press(accessButtons, allAccess);
    update();
    /* Фокус возвращаем в поиск: человек нажал «Сбросить фильтры» после того,
       как ничего не нашлось, — следующий шаг почти всегда новый запрос. Без
       этого фокус оставался на исчезнувшей кнопке (она скрывается вместе с
       пустым состоянием), и страница «теряла» место для клавиатуры и
       скринридера. preventScroll не даём: поиск стоит выше каталога, и
       прокрутка к нему — ожидаемое поведение. */
    search?.focus();
  }

  for (const button of categoryButtons) {
    button.addEventListener('click', () => {
      category = button.dataset.filter ?? 'all';
      press(categoryButtons, button);
      update();
    });
  }

  for (const button of accessButtons) {
    button.addEventListener('click', () => {
      access = (button.dataset.access as AccessFilter | undefined) ?? 'all';
      press(accessButtons, button);
      update();
    });
  }

  search?.addEventListener('input', update);
  /* type="search" в браузерах показывает крестик очистки: он меняет value без
     события input, поэтому ловим ещё и `search`. */
  search?.addEventListener('search', update);
  resetButton?.addEventListener('click', reset);

  update();

  return {
    state: () => ({ query: search?.value ?? '', category, access, visible: cards.filter((c) => !c.hidden).length, total: cards.length }),
    reset,
    update,
  };
}
