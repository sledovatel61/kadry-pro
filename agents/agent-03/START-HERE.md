# Задача 8 — точка входа для оркестратора

**Ветка:** `paid-kit-64` · **PR:** [#27](https://github.com/sledovatel61/kadry-pro/pull/27) ·
**HEAD:** взять командой `git rev-parse HEAD` в ветке (SHA меняется с каждым коммитом и не дублируется здесь намеренно)
**Состояние:** OPEN, MERGEABLE/CLEAN, **не влит и не задеплоен**. `main` = `74d5c01`.

## Как забрать и прочитать

```bash
git clone --branch paid-kit-64 --single-branch https://github.com/sledovatel61/kadry-pro.git
cd kadry-pro
git log --oneline -1        # последний коммит ветки
cat agents/agent-03/START-HERE.md          # этот файл
cat agents/agent-03/PAID-KIT-64-DOCX.md    # полный отчёт, 559 строк
```

Если репозиторий уже склонирован:

```bash
git fetch origin paid-kit-64
git checkout paid-kit-64 && git reset --hard origin/paid-kit-64
```

Для проверки без клонирования:

```bash
gh pr view 27 --repo sledovatel61/kadry-pro
gh pr diff 27 --repo sledovatel61/kadry-pro --name-only   # 55 файлов
```

## Что читать в каком порядке

| Раздел отчёта | Строка | О чём |
|---|---|---|
| 1. Актуальный main и источник DOCX | 7 | 64 файла на Drive, сверка с каталогом |
| 2. Комплект и контрольная сумма | 46 | ZIP, SHA-256, как собран, проверки архива |
| 3. Путь заявки, оплаты и выдачи | 160 | что автоматическое, а что ручное |
| **3a. План закрытия платных DOCX** | 217 | пофайлово, с учётом индивидуальных прав |
| **3b. Путь заявки на полный комплект** | 365 | кнопка «Весь набор» → `package=full` |
| 4. Старый `free-bundle-20.zip` | 398 | где был, что сделано, разделение проверка/изменение |
| 5. PR | 464 | границы изменений |
| 6. Место в Git и история | 470 | что освободилось, что осталось в истории |
| 7. Что проверено и как | 487 | таблица проверок, HTTP-статусы |
| 8. Что нужно от владельца | 536 | открытые решения |

## Ключевые числа

* **ZIP:** `kadry-pro-64-docx.zip`, 64 DOCX, **2 583 655 Б**
  * SHA-256 `6bec2076dce2a6d92be7b30f3cc7eb5cad51ae67c0172edb99c73cc4ee2201a0`
  * MD5 `8544d179fec9be9050cb4ab2e4055b04`
  * лежит в **закрытой** папке Drive (только владелец), в Git его нет
* **Манифест:** `agents/agent-03/manifest-64-docx.tsv`, SHA-256
  `b3cdc33d24f88ea854887c92dfe3c70794fab109a6dff50c60e2e604fbb53a98`
* **Проверки:** `site` 211/211, `relay` 77/77, typecheck ×2 чисто,
  `npm run check` без замечаний, корень 188 файлов / 25,25 МБ

## Файлы задачи в ветке

```
agents/agent-03/START-HERE.md          ← этот файл
agents/agent-03/PAID-KIT-64-DOCX.md    ← полный отчёт
agents/agent-03/build-paid-kit.mjs     ← сборка ZIP из папки с DOCX
agents/agent-03/manifest-64-docx.tsv   ← 64 строки: №, MD5, размер, имя
site/scripts/retire-free-bundle.mjs    ← изъятие архива (изменение) + аудит (проверка)
site/scripts/check-templates.mjs       ← только проверка, ничего не меняет
site/scripts/export-root.mjs           ← сборка: архив не копируется в артефакт
site/src/pages/shablony.astro          ← кнопка «Весь набор» → package=full
site/tests/{templates.test.mjs,paid-templates-ui.test.ts}
relay/src/paid-templates.ts            ← тексты заданий без ссылки на архив
```

## Главное, что нельзя потерять при передаче

1. **Права на Drive не менялись.** Проверена **выборка**: обе папки и 4 файла
   (01, 02, 23, 64). В выборке у файлов есть собственное право
   `anyoneWithLink`, а не только наследование. Считать это доказанным для всех
   64 нельзя — нужен запрос по каждому id (шаг 0 плана).
2. **Обе папки открыты как `anyone/reader`** (корневая — тоже `reader`; более
   раннее указание `writer` в отчёте устарело).
3. **Заглушка — не HTTP 410.** GitHub Pages отдаёт `/shablony/gone/` с кодом
   200. Живой статус после деплоя не проверен (прямой HTTPS из песочницы закрыт).
4. **20 бесплатных DOCX не тронуты**: на сборке 20 из 20 ссылок, платных id 0.
5. **Оплата и выдача — ручные.** Платёжных интеграций нет, автовыдачи нет.
6. **Реальные заявки не отправлялись.**
