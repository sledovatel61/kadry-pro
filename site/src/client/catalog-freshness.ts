/**
 * Сверка версии прайса между страницей и воркером — в браузере.
 *
 * Зачем это нужно отдельно от серверной проверки. Серверная (`checkTemplatePrice`
 * в `relay/src/paid-templates.ts`) ловит расхождение, когда НОВЫЙ воркер получает
 * заявку от СТАРОЙ страницы: он видит другую метку каталога и предупреждает
 * Марию. Обратный случай — посетитель на НОВОЙ странице, а воркер ещё СТАРЫЙ —
 * сервер поймать не может: в старом коде сверки нет вовсе. Тогда он молча
 * подставит свою цену (500 ₽ вместо 1 000 ₽), и Мария назовёт клиенту цифру,
 * которой тот не видел.
 *
 * Здесь мы этот случай закрываем с другой стороны: страница один раз спрашивает
 * `/health`. Новый воркер отвечает полем `catalogVersion`; если поля нет или метка
 * другая — версии не совпали, и в окне заявки появляется честная строка «цену
 * подтвердит Мария». Ничего не блокируется и не пересчитывается: цена из
 * браузера как не была доверенной, так и не становится.
 *
 * Проверка необязательная: сеть может не ответить (офлайн, блокировщик,
 * CORS) — тогда просто молчим и не показываем ложную тревогу.
 */

export type CatalogFreshness = 'ok' | 'stale' | 'unknown';

export interface CatalogVersionResponse {
  ok?: boolean;
  catalogVersion?: string;
}

/** Разбор ответа `/health`: сравниваем метку воркера с меткой страницы. */
export function catalogFreshness(pageVersion: string | null, health: unknown): CatalogFreshness {
  if (!pageVersion) return 'unknown';
  if (!health || typeof health !== 'object') return 'unknown';
  const raw = (health as CatalogVersionResponse).catalogVersion;
  /* Поле отсутствует — воркер собран до появления метки. Это и есть «старый
     воркер»: цены в нём могут быть прежними, поэтому честно считаем stale. */
  if (typeof raw !== 'string' || raw.trim() === '') return 'stale';
  return raw.trim().toLowerCase() === pageVersion.toLowerCase() ? 'ok' : 'stale';
}

/** Текст пометки в окне заявки; пусто — показывать нечего. */
export function catalogFreshnessNote(state: CatalogFreshness): string {
  return state === 'stale'
    ? 'Цены на этой странице могли обновиться, а сервис заявок ещё работает на прежней версии прайса. Заявку можно отправлять: точную стоимость Мария подтвердит при ответе.'
    : '';
}

/**
 * Спросить `/health` и вернуть состояние. Никогда не бросает: любая ошибка —
 * `unknown` (не показываем тревогу, когда сами не уверены).
 */
export async function fetchCatalogFreshness(
  healthUrl: string,
  pageVersion: string | null,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CatalogFreshness> {
  if (!pageVersion || !healthUrl || typeof fetchImpl !== 'function') return 'unknown';
  try {
    const res = await fetchImpl(healthUrl, { method: 'GET', headers: { accept: 'application/json' } });
    if (!res.ok) return 'unknown';
    return catalogFreshness(pageVersion, await res.json());
  } catch {
    return 'unknown';
  }
}
