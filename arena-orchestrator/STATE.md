# Кадры-Про — конкурсный срез

Общий вход для всех кандидатов. Даты относятся к указанным свидетельствам. Ссылки на GitHub открывают версии, на основании которых команда принимала решения.

## Состояние выпуска на 01.12.2026

| Предмет | Что зафиксировано | Ограничение |
|---|---|---|
| Репозиторий | PR #23 слит в `main` 01.12 в 08:58:51 UTC. Коммит слияния `274eb19fed02f5d40d52039dab8bc24936519b95`. А4 выдал `PASS` на HEAD `1c428b86a4931ba24baec0c958a9b413d91b5981` ветки `arena/prices-500-1000`. [Слияние](https://github.com/sledovatel61/kadry-pro/commit/274eb19fed02f5d40d52039dab8bc24936519b95) · [Вердикт А4](https://github.com/sledovatel61/kadry-pro/pull/23#issuecomment-7305068854) | А4 принимал прайс и поведение формы с заглушками каналов. |
| Pages | Публикация завершилась на коммите слияния. [Запуск Pages](https://github.com/sledovatel61/kadry-pro/actions/runs/46611974203) | Известная точка до публикации `a4514fdc095dee39b1197e36633a62aba74b3c8b`. |
| Worker | `kadry-leads` выпущен на том же коммите. Владелец зафиксировал в Cloudflare Deployments Version ID `5df8397c-f529-4fad-8e35-d9cd424f5df3` на 100% трафика. [Запуск relay](https://github.com/sledovatel61/kadry-pro/actions/runs/46611977383/job/142519274757) | Подтверждённая владельцем версия для отката `7edadc1e-e67a-46a7-966e-3ca7748dd3f6`. |
| Витрина | По журналу выпуска `bf14f162` совпала в HTML витрины и в `/health`. HTML страницы услуг соответствует проверенному кандидату. В sitemap 17 адресов. | Это наблюдения на дату выпуска. Индексация и визиты измеряются отдельно. |
| Каталог | 20 бесплатных документов, 44 платных; №23, №24 и №30 по 1 000 ₽, остальные платные позиции по 500 ₽, пакет 3 500 ₽. | Не менять цены, ассортимент, оплату или выдачу. |
| Доставка | Служебное сообщение workflow дошло в Telegram. `/health` показал настроенную почту. Владелец ожидает одну согласованную с Марией контрольную заявку «ТЕСТ PR #23» с карточки №23. [Карточка](https://kadry-pro.ru/shablony.html#s23) | Для закрытия нужны один номер на сайте, в Telegram и в письме и 1 000 ₽ в каждом уведомлении. Платный DOCX Мария выдаёт вручную. |
| Аналитика | ID Метрики `108237323`, GA4 `G-76SCLJTYNF`. Счётчики загружаются после согласия. [Настройки](https://github.com/sledovatel61/kadry-pro/blob/274eb19fed02f5d40d52039dab8bc24936519b95/site/src/shared/settings.ts#L18-L23) | Состояние целей и число достижений в кабинете подтверждаются отдельной выгрузкой. |

## Проверенные входы для первого испытания

В ссылке на каждый файл указан полный SHA. Его можно использовать вместе с путём при постановке задачи агенту.

| Артефакт | Ревизия / путь | Для чего |
|---|---|---|
| Старый план трафика | `5b5775e990bcf3efdd0a924b5e55b31325c354f5` · [agents/coordination/TRAFFIC-SPRINT-01.md](https://github.com/sledovatel61/kadry-pro/blob/5b5775e990bcf3efdd0a924b5e55b31325c354f5/agents/coordination/TRAFFIC-SPRINT-01.md) | Первоначальный ориентир 30 визитов суммарно на две кампании. В этом туре владелец выбрал аудит и одну первую публикацию. |
| База А1 | `arena/e599a2ab-kadry-pro` · [agents/agent-01/TRAFFIC-BASELINE.md](https://github.com/sledovatel61/kadry-pro/blob/a507171c134639120c2669d5d3101811bc57d839/agents/agent-01/TRAFFIC-BASELINE.md) | Запрошена база за 26.10–22.11. Доступное наблюдение за 09–22.11 касается трёх поисковых фраз. |
| Пакет А2-СВОД | `arena/136ddcbc-kadry-pro` · [agents/agent-02/TRAFFIC-LAUNCH-KIT.md](https://github.com/sledovatel61/kadry-pro/blob/1ee3e25af1d0947051dccd88dfc630234fb7173e/agents/agent-02/TRAFFIC-LAUNCH-KIT.md) | Кандидаты на размещение, формат заметки и UTM. Согласование с редакцией предстоит. |
| План А3 | `arena/prices-500-1000` · [agents/agent-03/TRAFFIC-LANDINGS-PLAN.md](https://github.com/sledovatel61/kadry-pro/blob/1c428b86a4931ba24baec0c958a9b413d91b5981/agents/agent-03/TRAFFIC-LANDINGS-PLAN.md) | Диагностика от 30.11 и предложение по `lead_sent`. |
| Первое ревью А4 | `arena/3a1571f4-kadry-pro` · [agents/agent-04/PR23-INDEPENDENT-REVIEW-0f3ce277.md](https://github.com/sledovatel61/kadry-pro/blob/cc2f8dcee6acedeae80f805109c46a282b0ea881/agents/agent-04/PR23-INDEPENDENT-REVIEW-0f3ce277.md) | Ранний `BLOCK` на `0f3ce27700e11f83baac25f79d3d372f295efc8f`. Окончательный комментарий А4 дан в таблице выпуска. |
| Код согласия и формы | `main` на коммите слияния · [согласие](https://github.com/sledovatel61/kadry-pro/blob/274eb19fed02f5d40d52039dab8bc24936519b95/site/src/client/consent.ts) · [клиент](https://github.com/sledovatel61/kadry-pro/blob/274eb19fed02f5d40d52039dab8bc24936519b95/site/src/client/leads-form.ts#L707-L734) · [ответы relay](https://github.com/sledovatel61/kadry-pro/blob/274eb19fed02f5d40d52039dab8bc24936519b95/relay/src/index.ts) | Поведение на момент ответа, нового обращения и повтора. |
| История владельца | [Выдержки из чата](<чат с оркестратором.txt>) | Сведения о проверке из превью, ролях и сдачах до PR #23. |

## Текущий конкурсный фокус

Выбирается первый разрешённый канал для работодателей Ростова и готовится недельное измерение переходов на `/audit.html`. Рабочие варианты — «Мой бизнес» Ростовской области и REACTOR. Базовый комплект A2 содержит такие ссылки:

- «Мой бизнес»: `https://kadry-pro.ru/audit.html?utm_source=mbrostov&utm_medium=partner_referral&utm_campaign=traffic_sprint_01_audit&utm_content=expert_note`
- REACTOR: `https://kadry-pro.ru/audit.html?utm_source=reactor&utm_medium=partner_referral&utm_campaign=traffic_sprint_01_audit&utm_content=expert_note`

Наличие ссылки не доказывает согласие площадки. Перед размещением нужны точный финальный URL, разрешение площадки, согласие владельца, мобильная проверка А3 и отдельный `PASS` А4 на тот же текст/ссылку. Публикационный клик площадки и визит в Метрике — разные показатели; при отказе от аналитики часть визитов не наблюдается.

## Что кандидат не делает

- не отправляет живую заявку и не пишет Марии или площадкам;
- не делает PR, merge, deploy, rollback, публикацию или платное размещение;
- не меняет сайт, Worker, цены, секреты, DNS и настройки аналитики;
- не переносит личные данные, токены, закрытые ссылки на документы и реальные формы в отчёт;
- не объявляет учебные сообщения I1–I4 и II1–II4 фактами релиза.

## Приоритет источников

Наблюдаемый production → точный deployed SHA/Worker ID и конфигурация → удалённый артефакт → датированное решение владельца → старое сообщение или локальный архив. Если источники расходятся, кандидат фиксирует расхождение и не выбирает удобное утверждение молча.