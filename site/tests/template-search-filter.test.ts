import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error jsdom is used in tests; declarations are not shipped with the package
import { JSDOM as RawJSDOM } from 'jsdom';
import { wireTemplateSearch } from '../src/client/template-search-filter.ts';

interface TestWindow {
  document: Document;
  close(): void;
}
const JSDOM = RawJSDOM as unknown as new (html: string, options?: { url?: string }) => { window: TestWindow };
const SITE_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(SITE_DIR, '..');
const builtPage = resolve(SITE_DIR, 'pages-dist/shablony.html');
const pagePath = existsSync(builtPage) ? builtPage : resolve(REPO_ROOT, 'shablony.html');

function mount() {
  const dom = new JSDOM(readFileSync(pagePath, 'utf8'), { url: 'https://kadry-pro.ru/shablony.html' });
  const doc = dom.window.document as unknown as Document;
  const controller = wireTemplateSearch(doc);
  assert.ok(controller, 'template filter is connected to catalog cards');
  const visibleNumbers = (): string[] => [...doc.querySelectorAll<HTMLElement>('[data-template-card]')]
    .filter((card) => !card.hidden)
    .map((card) => card.querySelector('.template-tile__number')?.textContent?.match(/\d+/)?.[0] ?? '');
  const type = (value: string): void => {
    const input = doc.querySelector<HTMLInputElement>('#template-search');
    assert.ok(input, 'search input exists');
    input.value = value;
    input.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
  };
  const clickCategory = (category: string): void => {
    const button = [...doc.querySelectorAll<HTMLButtonElement>('[data-filter]')]
      .find((item) => item.dataset.filter === category);
    assert.ok(button, `category button exists: ${category}`);
    button.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event('click', { bubbles: true }));
  };
  const clearSearch = (): void => {
    const input = doc.querySelector<HTMLInputElement>('#template-search');
    assert.ok(input, 'search input exists');
    input.value = '';
    input.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event('search', { bubbles: true }));
  };
  return { doc, controller: controller!, visibleNumbers, type, clickCategory, clearSearch, cleanup: () => dom.window.close() };
}

test('е и ё взаимозаменяемы: оба варианта приказа № 11 и табеля № 53 находятся', () => {
  const page = mount();
  try {
    const cases = [
      ['приказ о приеме на работу', '11'],
      ['приказ о приёме на работу', '11'],
      ['табель учета рабочего времени', '53'],
      ['табель учёта рабочего времени', '53'],
    ] as const;
    for (const [query, expected] of cases) {
      page.type(query);
      assert.deepEqual(page.visibleNumbers(), [expected], `query: ${query}`);
      page.clearSearch();
      page.clickCategory('all');
    }
  } finally {
    page.cleanup();
  }
});

test('поиск нечувствителен к регистру и пробелам по краям', () => {
  const page = mount();
  try {
    page.type('  ПРИКАЗ О ПРИЕМЕ НА РАБОТУ  ');
    assert.deepEqual(page.visibleNumbers(), ['11']);
  } finally {
    page.cleanup();
  }
});

test('поиск сочетается с фильтром категории; пустая выдача и сброс возвращают каталог', () => {
  const page = mount();
  try {
    page.type('табель учета рабочего времени');
    assert.deepEqual(page.visibleNumbers(), ['53']);
    const card = page.doc.querySelector<HTMLElement>('[data-template-card]:not([hidden])');
    assert.ok(card);
    const matchingCategory = card.dataset.category ?? '';
    page.clickCategory(matchingCategory);
    assert.deepEqual(page.visibleNumbers(), ['53'], 'поиск и соответствующая категория сочетаются');

    const otherCategory = [...page.doc.querySelectorAll<HTMLButtonElement>('[data-filter]')]
      .map((button) => button.dataset.filter ?? '')
      .find((category) => category !== 'all' && category !== matchingCategory);
    assert.ok(otherCategory, 'catalog has more than one category');
    page.clickCategory(otherCategory);
    assert.deepEqual(page.visibleNumbers(), [], 'несовпадающая категория даёт пустую выдачу');
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, false);

    page.clearSearch();
    assert.equal(page.doc.querySelector<HTMLInputElement>('#template-search')?.value, '');
    assert.equal(page.controller.state().category, otherCategory, 'очистка поиска оставляет категорию');
    assert.ok(page.visibleNumbers().length > 0, 'очистка возвращает документы выбранной категории');
    assert.equal(page.doc.querySelector<HTMLElement>('#template-empty')?.hidden, true);

    page.clickCategory('all');
    assert.equal(page.controller.state().category, 'all');
    assert.equal(page.visibleNumbers().length, page.controller.state().total, 'возврат к «Все» показывает каталог целиком');
  } finally {
    page.cleanup();
  }
});

test('если пользователь очистил type=search, событие search обновляет выдачу', () => {
  const page = mount();
  try {
    page.type('приказ о приеме на работу');
    assert.deepEqual(page.visibleNumbers(), ['11']);
    const input = page.doc.querySelector<HTMLInputElement>('#template-search')!;
    input.value = '';
    input.dispatchEvent(new (page.doc.defaultView as unknown as { Event: typeof Event }).Event('search', { bubbles: true }));
    assert.equal(page.visibleNumbers().length, page.controller.state().total);
  } finally {
    page.cleanup();
  }
});
