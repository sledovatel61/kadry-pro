/** Client-side search and category filtering for the template catalog. */
export interface TemplateFilterController {
  update(): void;
  state(): { query: string; category: string; visible: number; total: number };
}

interface TemplateCard extends HTMLElement {
  __normalizedSearchText?: string;
}

/** Apply the same normalization to the user query and every indexed card. */
export const normalizeTemplateSearch = (value: string): string =>
  value.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');

export function wireTemplateSearch(root: ParentNode): TemplateFilterController | null {
  const cards = [...root.querySelectorAll<TemplateCard>('[data-template-card]')];
  if (!cards.length) return null;

  const search = root.querySelector<HTMLInputElement>('#template-search');
  const categoryButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-filter]')];
  const results = root.querySelector<HTMLElement>('#template-results');
  const empty = root.querySelector<HTMLElement>('#template-empty');
  let category = 'all';

  function update(): void {
    const query = normalizeTemplateSearch(search?.value ?? '');
    let visible = 0;

    for (const card of cards) {
      if (card.__normalizedSearchText === undefined) {
        card.__normalizedSearchText = normalizeTemplateSearch(card.dataset.title ?? '');
      }
      const matchesCategory = category === 'all' || card.dataset.category === category;
      const matchesQuery = !query || card.__normalizedSearchText.includes(query);
      card.hidden = !(matchesCategory && matchesQuery);
      if (!card.hidden) visible++;
    }

    if (results) results.textContent = `Показано ${visible} из ${cards.length} документов`;
    if (empty) empty.hidden = visible !== 0;
  }

  for (const button of categoryButtons) {
    button.addEventListener('click', () => {
      category = button.dataset.filter ?? 'all';
      for (const item of categoryButtons) {
        const active = item === button;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', String(active));
      }
      update();
    });
  }

  search?.addEventListener('input', update);
  // Native search-field clearing can emit `search` without an `input` event.
  search?.addEventListener('search', update);

  update();
  return {
    update,
    state: () => ({ query: search?.value ?? '', category, visible: cards.filter((card) => !card.hidden).length, total: cards.length }),
  };
}
