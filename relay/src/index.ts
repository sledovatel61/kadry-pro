/**
 * kadry-leads — прослойка между статическим сайтом kadry-pro.ru на GitHub Pages
 * и Telegram-группой Марии плюс почтой. Заменяет американский Formspree.
 *
 * Контракт (на него завязаны клиент сайта и тесты — менять нельзя):
 *   GET  /health             → { ok, service:'kadry-leads', time, telegram, email, emailTo,
 *                               consentVersion, kv, reviews, reviewsKv, reviewsModeration, files }
 *   POST /leads              → 201 { ticket, status:'accepted', duplicate, delivered{telegram,email} }
 *                              Поле `download` не возвращается никогда: заявка — не оплата.
 *                              400 { error:{ code:'validation'|'bad_json'|'consent_version', message, fields? } }
 *                              422 { error:{ code:'idempotency_legacy', message }, ambiguous:true, ticket }
 *                                  — заявка под ключом уже была, что именно отправляли — неизвестно;
 *                                    ничего не доставлено. Именно не-2xx и не-409, чтобы старый
 *                                    клиент показал текст, не скрыл форму и не повторил отправку.
 *                                  Повтор ТЕМ ЖЕ ключом после предупреждения — это подтверждение:
 *                                  заявка доставляется как новая, 201 { ticket, duplicate:false }.
 *                                  Без этого инструкция «нажмите ещё раз» была бы невыполнимой
 *                                  для старого клиента, который ключ не перевыпускает.
 *                              403 { error:{ code:'origin', … } }
 *                              429 { error:{ code:'too_many', … } } + Retry-After
 *   GET  /files/:token       → PDF из приватного бакета по подписанной ссылке
 *   POST /reviews            → 201 { ok:true, status:'published', id }  (отзыв сразу на сайте)
 *   GET  /reviews            → { items:[{id,author,text,rating,publishedAt,reply?}], total } — публично
 *   GET  /reviews/inbox      → { items:[…] } со статусами (ключ GitHub из /manage/)
 *   POST /reviews/moderate   → { ok:true } — { id, action:'hide'|'publish'|'delete' }
 *   POST /reviews/reply      → { ok:true } — { id, reply:'…' }
 *
 * Секреты (wrangler secret put): BOT_TOKEN, TELEGRAM_CHAT_ID, BREVO_API_KEY или
 * RESEND_API_KEY, FILE_TOKEN_SECRET.
 * Переменные (wrangler.toml): ALLOWED_ORIGINS, SITE_NAME, SITE_ADDRESS, CONSENT_VERSION, EMAIL_TO, GITHUB_REPO.
 */
import { validateLead, type LeadPayload } from './validate.ts';
import { composeTelegram, sendTelegram } from './telegram.ts';
import { checkTemplatePrice, RELAY_CATALOG_VERSION } from './paid-templates.ts';
import { emailProvider, sendEmail, DEFAULT_EMAIL_TO } from './email.ts';
import { mailStatus, markMailOk, markMailFailed } from './mail-status.ts';
import { handleReview, reviewsHealth, type ReviewsStore } from './reviews.ts';
import { handleLiveReviews, liveReviewsHealth } from './reviews-live.ts';
import { allowedOrigins } from './origins.ts';
import { hashIp, json, err } from './http.ts';
import { verifyFileToken, serveFile, signingSecret, type R2Like } from './files.ts';

export interface Env {
  BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_API_BASE?: string;
  ALLOWED_ORIGINS?: string;
  SITE_NAME?: string;
  SITE_ADDRESS?: string;
  CONSENT_VERSION?: string;
  /** Почта-дубль: включается наличием ключа сервиса (Brevo или Resend). */
  BREVO_API_KEY?: string;
  RESEND_API_KEY?: string;
  EMAIL_TO?: string;
  EMAIL_FROM?: string;
  /** Необязательный KV: лимиты, идемпотентность и живые отзывы переживают перезапуск. */
  KADRY_KV?: KVNamespace;
  /** Старый код модерации. Необязателен: основной вход — ключ GitHub из /manage/. */
  REVIEWS_INBOX_KEY?: string;
  /** Репозиторий для проверки ключа GitHub. По умолчанию — сайт kadry-pro. */
  GITHUB_REPO?: string;
  /** Секрет подписи ссылок на файлы. Пусто — соль из BOT_TOKEN. */
  FILE_TOKEN_SECRET?: string;
  /** Приватный бакет R2 с полными шаблонами. Пока его нет, /files отвечает 404. */
  TEMPLATES?: R2Like;
}

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const allowed = allowedOrigins(env);
  const origin = req.headers.get('origin') ?? '';
  const ok = allowed.includes(origin) || allowed.includes('*');
  return {
    /* Не разрешено (в том числе пустой список) — отдаём `null`: браузер такой
       ответ заблокирует, и подставлять чужой адрес из конфига не нужно. */
    'access-control-allow-origin': ok ? origin : 'null',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    /* `authorization` — вход в модерацию тем же ключом GitHub, что и в /manage/. */
    'access-control-allow-headers': 'content-type, authorization, x-inbox-key',
    /* `retry-after` на 429 не входит в safelist, поэтому без этого заголовка
       кросс-доменный JS не видит, через сколько секунд повторять. */
    'access-control-expose-headers': 'retry-after',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

/** K-1121-4821: буква + ММДД + 4 цифры, как в серверных талонах. */
export function makeTicket(now: Date = new Date(), rand: () => number = Math.random): string {
  const msk = new Date(now.getTime() + 3 * 3600_000);
  const mm = String(msk.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(msk.getUTCDate()).padStart(2, '0');
  const n = 1000 + Math.floor(rand() * 9000);
  return `K-${mm}${dd}-${n}`;
}

/* ---------- лимиты и идемпотентность ---------- */

const mem = new Map<string, { v: string; exp: number }>();
const memGet = (k: string): string | null => {
  const hit = mem.get(k);
  if (!hit) return null;
  if (hit.exp < Date.now()) { mem.delete(k); return null; }
  return hit.v;
};
const memPut = (k: string, v: string, ttl: number): void => { mem.set(k, { v, exp: Date.now() + ttl * 1000 }); };

/** Очистка памяти изолята. Нужна тестам: без KV лимиты и идемпотентность
 *  живут в этом же Map, и тесты мешали бы друг другу. В бою не вызывается. */
export function resetMemoryStore(): void { mem.clear(); }

const kvGet = async (env: Env, k: string): Promise<string | null> =>
  env.KADRY_KV ? env.KADRY_KV.get(k) : memGet(k);
const kvPut = async (env: Env, k: string, v: string, ttl: number): Promise<void> => {
  if (env.KADRY_KV) await env.KADRY_KV.put(k, v, { expirationTtl: ttl });
  else memPut(k, v, ttl);
};

/* Приём отзывов живёт в ./reviews.ts, но лимиты и идемпотентность у него общие
   с заявками: тот же KV, та же память изолята, только другие ключи. */
const reviewStore = (env: Env): ReviewsStore => ({
  get: (k) => kvGet(env, k),
  put: (k, v, ttl) => kvPut(env, k, v, ttl),
});

/** Простой счётчик: N заявок с одного адреса за 10 минут. */
export const LEAD_LIMIT = { max: 5, windowSec: 600 };

async function tooMany(env: Env, ipHash: string): Promise<{ ok: boolean; retry: number }> {
  const key = `rl:${ipHash}`;
  const raw = await kvGet(env, key);
  const n = raw ? Number(raw) || 0 : 0;
  if (n >= LEAD_LIMIT.max) return { ok: false, retry: LEAD_LIMIT.windowSec };
  await kvPut(env, key, String(n + 1), LEAD_LIMIT.windowSec);
  return { ok: true, retry: 0 };
}

/**
 * Возврат списанной попытки, когда доставка не удалась.
 *
 * Лимит — защита от спама, а не наказание за сбой на нашей стороне. Раньше
 * счётчик рос до отправки: пять 502 от лежащего Telegram/почты — и живой
 * человек получал 429 на шестой попытке, хотя ни одна заявка не дошла.
 */
async function releaseLeadSlot(env: Env, ipHash: string): Promise<void> {
  const key = `rl:${ipHash}`;
  const raw = await kvGet(env, key);
  const n = raw ? Number(raw) || 0 : 0;
  if (n <= 0) return;
  await kvPut(env, key, String(n - 1), LEAD_LIMIT.windowSec);
}

/* ---------- заявка ---------- */

/** Сколько живёт запись идемпотентности и связанное с ней предупреждение. */
const IDEM_TTL = 86400;

/** Тело заявки: больше 64 КБ — это не заявка, а попытка что-то залить. */
const LEAD_MAX_BYTES = 64 * 1024;

async function readLead(req: Request): Promise<unknown | null> {
  const len = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(len) && len > LEAD_MAX_BYTES) return null;
  try { return await req.json(); } catch { return null; }
}

/**
 * Отпечаток содержимого заявки: по нему отличаем «человек нажал Отправить
 * ещё раз с теми же данными» от «данные исправили, нужна новая заявка».
 * Телефон берём нормализованный, шаблон — из проверенных полей.
 */
export async function leadFingerprint(lead: LeadPayload): Promise<string> {
  const parts: string[] = [lead.kind, lead.name, lead.phone, lead.contact_method];
  if (lead.kind === 'template') {
    parts.push(lead.template.package, lead.template.id ?? '-', lead.email ?? '', lead.message ?? '');
  } else if (lead.kind === 'calculator') {
    parts.push(String(lead.calc.staff), String(lead.calc.salary_net), lead.calc.tariff, lead.message ?? '');
  } else {
    parts.push(lead.email ?? '', lead.message ?? '', lead.company ?? '', lead.service ?? '');
  }
  const data = new TextEncoder().encode(parts.join('\u0001'));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface SeenRecordArgs {
  env: Env;
  lead: LeadPayload;
  seen: string;
  idemKey: string;
  tplSig: string;
}

/**
 * Что делать, если ключ идемпотентности уже встречался.
 *
 * Возвращает готовый `Response` или `null` — «доставить заявку как новую»
 * (человек подтвердил отправку после предупреждения либо данные изменились).
 *
 * Формат записи: `талон|хеш телефона|(резерв)|отпечаток шаблона|версия`.
 * Записи прежнего формата короче — в них нет отпечатка шаблона, и что именно
 * отправляли, неизвестно. Для такого случая важно поведение СТАРОГО клиента из
 * `main`, который ещё может работать в браузере:
 *
 *   • 2xx — покажет «Заявка принята» и скроет форму, хотя данные не доставлены;
 *   • 409 — автоматически повторит отправку новым ключом (молчаливый дубль);
 *   • 422 — покажет текст, оставит форму и НЕ повторит сам.
 *
 * Поэтому первая попытка получает 422 с понятной инструкцией. Но старый клиент
 * НЕ перевыпускает ключ (это делает только новый, в ветке 422), поэтому на
 * повторном нажатии он придёт с тем же ключом: если просто отдать 422 ещё раз,
 * инструкция «нажмите ещё раз» окажется невыполнимой и человек застрянет.
 * Поэтому отпечаток данных, о которых предупредили, запоминается в `idemwarn:`:
 * повтор по инструкции = сознательное подтверждение, заявка доставляется.
 * Изменённые данные дают другой отпечаток и доставляются сразу.
 */
async function resolveSeenRecord({ env, lead, seen, idemKey, tplSig }: SeenRecordArgs): Promise<Response | null> {
  const parts = seen.split('|');
  const ticket = parts[0] ?? '';
  const storedHash = parts[1] ?? '';
  const storedTpl: string | null = parts.length >= 4 ? (parts[3] ?? '') : null;

  const payloadSig = await leadFingerprint(lead);
  /* Отпечаток данных, о которых человеку уже показали предупреждение. */
  const warnKey = `idemwarn:${lead.idempotency_key}`;

  if (storedHash !== (await hashIp(lead.phone))) {
    return err(409, 'conflict', 'Ключ идемпотентности уже использован');
  }

  if (storedTpl === null) {
    /* Неоднозначный исход: заявка под этим ключом уже БЫЛА (возможно, её даже
       доставили — ответ мог потеряться), но что именно отправляли — неизвестно:
       в старой записи нет отпечатка шаблона.

       Код ответа выбирается по поведению СТАРОГО клиента из `main`, который всё
       ещё может работать в браузере:
         • 2xx — покажет «Заявка принята» и скроет форму: исправленные данные не
           доставлены, а человек уверен, что всё ушло;
         • 409 — автоматически повторит отправку новым ключом (молчаливый дубль);
         • 422 — покажет текст под формой, форму оставит и сам ничего не повторит.
       Первая попытка получает 422.

       Дальше человек нажимает «Отправить» ещё раз — старый клиент сохраняет
       прежний ключ, поэтому без специальной обработки он получал бы тот же 422
       вечно: инструкция была бы невыполнимой. Поэтому отпечаток данных, о
       которых мы предупредили, запоминается в `idemwarn:`. Повтор с ТЕМИ ЖЕ
       данными — это сознательное подтверждение: доставляем заявку как новую.
       Изменённые данные — тоже новая заявка, доставляем сразу. */
    const warned = await kvGet(env, warnKey);
    if (warned === null) {
      await kvPut(env, warnKey, payloadSig, IDEM_TTL);
      const hint = lead.kind === 'template'
        ? 'Если вы выбрали другой шаблон или изменили данные — нажмите «Отправить» ещё раз: заявка уйдёт как новая, с другим номером. Если сомневаетесь — позвоните: +7 (961) 302-21-12.'
        : 'Если вы изменили данные — нажмите «Отправить» ещё раз: заявка уйдёт как новая, с другим номером. Если сомневаетесь — позвоните: +7 (961) 302-21-12.';
      return json({
        ticket,
        status: 'ambiguous',
        duplicate: true,
        ambiguous: true,
        delivered: { telegram: false, email: false },
        error: {
          code: 'idempotency_legacy',
          message:
            `Заявка с этим ключом уже отправлялась раньше (номер ${ticket}), и что именно в ней было — неизвестно. `
            + 'Прежняя заявка могла быть уже доставлена. '
            + `Повторно ничего не отправлено, чтобы не создать дубль. ${hint}`,
        },
      }, 422);
    }
    /* Уже предупреждали: это подтверждение отправки — доставляем как новую. */
    return null;
  }

  if (storedTpl !== tplSig) {
    return err(409, 'conflict', 'Ключ идемпотентности уже использован');
  }
  /* Честный повтор: доставку не повторяем, но и не врём про неё.
     `delivered` неизвестен — значит его нет, а не true. */
  return json({ ticket, status: 'accepted', duplicate: true }, 201);
}

async function handleLead(req: Request, env: Env): Promise<Response> {
  const body = await readLead(req);
  if (body === null) return err(400, 'bad_json', 'Ожидался JSON-запрос');

  const v = validateLead(body);
  if (!v.ok) {
    if (v.error === 'bad_json') return err(400, 'bad_json', 'Ожидался JSON-запрос');
    return err(400, 'validation', 'Проверьте заполнение полей', v.fields);
  }
  const lead: LeadPayload = v.value;

  /* ---------- ловушки: что молчим, а что доставляем ----------

     Раньше любое непустое скрытое поле означало «бот»: ответ 201 с талоном,
     а доставки нет вообще. На телефоне автозаполнение (и менеджер паролей)
     охотно вписывает в скрытое поле `company_website` название компании или
     вообще что попало — и живая заявка исчезала, при этом человек видел
     «Заявка ушла». Владелец получил ровно это: талон K-1123-7857 и тишину.

     Теперь два разных случая:

     1. honeypot_hidden === true — клиент сам пометил поле как скрытое
        (`display:none` / `hidden`). Такое поле человек заполнить не может
        физически, поэтому это бот: молчим и ничего не отправляем.

     2. honeypot заполнен, но поле НЕ скрыто (офскрин-ловушка, которую видит
        автозаполнение). Считаем заявку подозрительной, но НЕ выбрасываем:
        доставляем её с явной пометкой, чтобы Мария сразу видела источник.
        Ложная отправка спама дороже, чем человек, который не дождался ответа.

     Отдельно: `form_started_at` остаётся, но у него теперь есть пометка.
     Быстрая отправка бывает не только у ботов (браузер восстановил черновик,
     автозаполнение заполнило всё разом), поэтому и здесь доставляем, а не
     молчим. Спам-защита стоит на подтверждённом телефоне, лимите по IP и
     ловушке из пункта 1 — они не ослаблены.

     Важно про текст ответа: `delivered` теперь заполняется ВСЕГДА, когда
     заявка реально доставлена. Раньше в ветке ловушки его не было вовсе, и
     клиент не мог отличить реальную доставку от тишины. */

  if (lead.honeypot_hidden === true && lead.honeypot.trim() !== '') {
    /* Боту отвечаем формальным успехом, но БЕЗ обещаний доставки: клиент по
       `delivered: false/false` покажет «подтверждения доставки нет» с телефоном,
       а не ложное «Мария ответит». Так и бот не отличим от «оба канала легли»
       (та же форма ответа), и живой человек, чьё автозаполнение умудрилось
       заполнить display:none-ловушку, получит шанс позвонить. */
    return json({
      ticket: makeTicket(), status: 'accepted', duplicate: false,
      delivered: { telegram: false, email: false },
    }, 201);
  }

  const suspicious: string[] = [];
  if (lead.honeypot.trim() !== '') suspicious.push('hidden-field');
  if (lead.form_started_at && Date.now() - lead.form_started_at < 4000) suspicious.push('too-fast');
  if (env.CONSENT_VERSION && lead.consent_version !== env.CONSENT_VERSION) {
    return err(400, 'consent_version', 'Версия согласия устарела. Обновите страницу и отправьте заявку снова.');
  }

  /* Идемпотентность: повторная отправка того же ключа возвращает тот же талон.
     В записи лежит отпечаток заявки: телефон и выбранный шаблон. Если по тому
     же ключу пришли другие данные (человек исправил номер или выбрал другой
     шаблон), это НЕ повтор — отвечаем 409, а клиент перевыпускает ключ.
     Иначе заявка на другой документ молча получила бы чужой талон. */
  const idemKey = `idem:${lead.idempotency_key}`;
  const tplSig = lead.kind === 'template'
    ? `${lead.template.package}:${lead.template.id ?? '-'}`
    : '';
  const seen = await kvGet(env, idemKey);
  if (seen) {
    const resolved = await resolveSeenRecord({ env, lead, seen, idemKey, tplSig });
    if (resolved) return resolved;
    /* resolveSeenRecord вернул null — запись уже переведена в новый формат,
       а данные изменились: это НОВАЯ заявка, доставляем её обычным путём. */
  }

  const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for') ?? 'unknown';
  const ipHash = await hashIp(ip);
  const rl = await tooMany(env, ipHash);
  if (!rl.ok) {
    return err(429, 'too_many', 'Слишком много заявок с вашего адреса. Повторите позже или позвоните нам.', undefined, {
      'retry-after': String(rl.retry),
    });
  }

  /* Каналы считаем ДО отправки. Раньше отсутствие Telegram было фатальным:
     воркер отдавал 502, хотя почта была настроена и жива — то есть заявка
     терялась из-за выключенного, а не сломанного канала. Теперь решение
     принимается ниже по факту: доставлено хотя бы куда-то — успех. */
  const telegramOn = Boolean(env.BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  const emailOn0 = Boolean(emailProvider(env));
  if (!telegramOn && !emailOn0) {
    console.error('[leads] ни один канал не настроен');
    return err(502, 'not_configured', 'Сервис не смог принять заявку. Позвоните нам, пожалуйста.');
  }

  const ticket = makeTicket();
  /* Проверка цены доставку не останавливает: заявка дороже, чем спор о цене.
     Результат уходит в уведомления (через сами каналы) и в ответ клиенту. */
  const priceMismatch = lead.kind === 'template' ? checkTemplatePrice(lead.template).mismatch : null;
  const composeOpts = {
    siteName: env.SITE_NAME ?? 'Кадры-Про',
    address: env.SITE_ADDRESS ?? 'Ростов-на-Дону',
    ...(suspicious.length ? { suspicious } : {}),
  };
  const text = composeTelegram(lead, ticket, composeOpts);

  /* Доставка в два канала. Заявка считается принятой, если сработал хотя бы один:
     Марии важнее увидеть заявку хоть где-то, чем потерять её из-за чужого сбоя.
     Идём параллельно — человек не должен ждать два последовательных запроса. */
  const emailOn = emailOn0;
  const telegramJob = (async (): Promise<string | null> => {
    if (!telegramOn) return 'telegram_not_configured';
    try {
      /* Сужаем типы здесь: выше уже проверено, что оба значения непустые. */
      await sendTelegram(text, {
        token: env.BOT_TOKEN as string,
        chatId: env.TELEGRAM_CHAT_ID as string,
        apiBase: env.TELEGRAM_API_BASE,
      });
      return null;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 120);
      console.error('[leads] telegram failed', msg);
      return msg;
    }
  })();
  const emailJob = (async (): Promise<string | null> => {
    if (!emailOn) return 'email_not_configured';
    try {
      await sendEmail({ lead, ticket, env, opts: composeOpts });
      await markMailOk(env);
      return null;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 120);
      console.error('[leads] email failed', msg);
      /* Причину видно в /health: emailLastError. */
      await markMailFailed(env, msg);
      return msg;
    }
  })();
  const [tgErr, mailErr] = await Promise.all([telegramJob, emailJob]);
  const delivered = { telegram: telegramOn && !tgErr, email: emailOn && !mailErr };
  if (!delivered.telegram && !delivered.email) {
    /* Ни один включённый канал не подтвердил приём. Отвечаем ошибкой, чтобы
       посетитель позвонил, а не ждал ответа, которого не будет. Попытку
       возвращаем: заявка не дошла, значит и лимит тратить было не на что. */
    await releaseLeadSlot(env, ipHash);
    return err(502, 'delivery', 'Не удалось доставить заявку. Позвоните нам, пожалуйста.');
  }

  /* «Заявка — не оплата». Раньше здесь сразу после заявки подписывалась ссылка
     на полный пакет в R2 и уходила в браузер: человек оставлял заявку и получал
     файл, ничего не заплатив. Оплаты и её проверки у прослойки нет, поэтому
     выдача закрыта: клиенту НИКОГДА не возвращается `download`, а Мария
     отправляет документ вручную после согласования оплаты. Токен подписи и
     бакет остаются только для служебного контура: /files/:token по-прежнему
     работает, но ссылку формирует человек, а не заявка. */
  /* Версия 2: у записи есть отпечаток шаблона, поэтому следующие повторы с тем
     же ключом однозначны — их разбирает первая ветка `resolveSeenRecord`. */
  await kvPut(env, idemKey, `${ticket}|${await hashIp(lead.phone)}||${tplSig}|2`, IDEM_TTL);
  return json({
    ticket, status: 'accepted', duplicate: false, delivered,
    /* Какие каналы вообще были подключены на момент отправки. Клиент по этому
       полю выбирает формулировку: нельзя обещать Telegram, если подтвердилась
       только почта (и наоборот). */
    channels: { telegram: telegramOn, email: emailOn },
    ...(suspicious.length ? { flagged: suspicious } : {}),
    /* Расхождение цены с каталогом (если есть) отдаём и клиенту. Поле
       необязательное: старый клиент его игнорирует, новый показывает строку
       «цену уточнит Мария». Саму заявку это не блокирует ни в одной ветке. */
    ...(priceMismatch ? { price_notice: priceMismatch } : {}),
  }, 201);
}

/* ---------- воркер ---------- */

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    const withCors = (r: Response): Response => {
      const headers = new Headers(r.headers);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      return new Response(r.body, { status: r.status, headers });
    };

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        const mail = emailProvider(env);
        const mailLog = mail ? await mailStatus(env) : {};
        return withCors(json({
          ok: true,
          service: 'kadry-leads',
          time: new Date().toISOString(),
          telegram: Boolean(env.BOT_TOKEN && env.TELEGRAM_CHAT_ID),
          email: emailProvider(env),
          emailTo: emailProvider(env) ? (env.EMAIL_TO ?? DEFAULT_EMAIL_TO) : undefined,
          /* Последняя попытка письма: код ошибки и время. Помогает понять, почему
             заявка пришла в Telegram, а письма нет, не открывая логи Cloudflare. */
          ...(mail ? {
            emailLastOk: mailLog.lastOk,
            emailLastError: mailLog.lastError,
            emailLastErrorAt: mailLog.lastErrorAt,
          } : {}),
          /* Версия согласия, которую принимает воркер. Сайт видит её здесь и не
             гадает, почему форма получает 400 consent_version. */
          consentVersion: env.CONSENT_VERSION ?? null,
          /* Версия ценового каталога, на которой собран ЭТОТ воркер. Страница
             присылает свою метку в заявке; по `/health` видно, совпадают ли
             ревизии сайта и воркера, не заходя в Cloudflare. Именно поэтому
             поле добавлено: версию кода иначе с бою не подтвердить. */
          catalogVersion: RELAY_CATALOG_VERSION,
          kv: Boolean(env.KADRY_KV),
          /* Приём отзывов и подписи файлов: смоук по этим полям понимает, что
             сборка доехала целиком. */
          ...reviewsHealth(env),
          ...liveReviewsHealth(env),
          files: Boolean(env.TEMPLATES) && Boolean(signingSecret(env)),
        }));
      }

      if (req.method === 'GET' && url.pathname.startsWith('/files/')) {
        const token = decodeURIComponent(url.pathname.slice('/files/'.length));
        const checked = await verifyFileToken(env, token);
        if (!checked.ok) {
          const message = checked.reason === 'expired'
            ? 'Срок действия ссылки истёк. Напишите Марии — вышлем файл заново.'
            : checked.reason === 'no_secret'
              ? 'Выдача файлов ещё не настроена.'
              : 'Ссылка неверная или устаревшая.';
          return withCors(new Response(JSON.stringify({ error: checked.reason, message }), {
            status: checked.reason === 'expired' ? 410 : 404,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          }));
        }
        /* Файл отдаём без CORS-обвязки: браузер скачивает его переходом, а не fetch. */
        return serveFile(env, checked.id);
      }

      if (req.method === 'POST' && url.pathname === '/leads') return withCors(await handleLead(req, env));

      if (req.method === 'POST' && url.pathname === '/reviews') {
        return withCors(await handleReview(req, env, { hashIp, store: reviewStore(env) }));
      }
      /* Живые отзывы: публичный список для страниц сайта и модерация по ключу. */
      const live = await handleLiveReviews(req, url, env, reviewStore(env));
      if (live) return withCors(live);

      return withCors(err(404, 'not_found', 'Неизвестный адрес'));
    } catch (e) {
      console.error('[relay] unhandled', String((e as Error)?.stack ?? e).slice(0, 400));
      return withCors(err(500, 'internal', 'Внутренняя ошибка сервиса. Позвоните нам, пожалуйста.'));
    }
  },
};
