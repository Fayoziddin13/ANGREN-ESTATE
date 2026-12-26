# Голосовой ввод для заявок Telegram

В форме после выбора сделки и типа объекта использовать только Workers Free и @cf/openai/whisper-large-v3-turbo. Включение требует проверенного бесплатного аккаунта Cloudflare и серверных переменных Vercel CF_VOICE_ACCOUNT_ID, CF_VOICE_TOKEN и CF_VOICE_PLAN=free. Если тариф аккаунта меняется, отключить интеграцию заранее. Флаг сам не проверяет подписку. Платных резервных API и операций с тарифом нет.

После настройки повторно развернуть с переменными и проверить реальный синтетический аудиопример без публикации. При ошибке отключить флаг и сохранить текстовый режим.

---

# Production · Выпуск 30b4f16

Этот раздел обновляет статус выпуска из предыдущего отчёта.

- PASS — после отдельного согласия владельца Production получил 20261226120000_review_before_payment.sql и 20261226121000_localized_publication.sql в указанном порядке. Оба RPC совпали с Test после нормализации CRLF.
- PASS — main обновлён с 91f024d до 30b4f166bf51e858854a5daeb73b105a105d6654. GitHub получил [Vercel success](https://vercel.com/fayoziddin13s-projects/angren-estate/45i31dNEQHPa5AJw2xesdCtMbgtb).
- PASS — angrenestate.uz и компактный каталог HTTP 200, 46 объектов. Конфигурация HTTP 200, listing_intake=true, pricing_model=simple, payments_available=true. Гостевые запросы к API заявок и счётчику уведомлений получили 401.
- BLOCKED — закрытые логи Vercel и полный авторизованный E2E. Реальных платежей и сообщений не было. Не повторять миграции. Дальше наблюдать за первой реальной заявкой и доставкой уведомлений.

---

# ANGREN ESTATE · Обновление по аудиту 26.12.2026

База работы — main 91f024d8ceeced8b61107a92cde9ae3a17627a46. Изолированный worktree, точка восстановления backup/before-upgrade-20261226. Архив ниже сохранён. Старое правило оплаты до проверки относится только к ранее созданным заявкам.

## Очерёдность и критерии выпуска

1. **PASS — локальная реализация.** Устранить цикл Mini App, объединить параллельные чтения избранного, убрать telegram_users, сократить запросы и объём выдачи. Критерий стенда — один вход и одно чтение на двух потребителей.
2. **PASS — Test DB.** Новая заявка до решения администратора не создаёт заказ. При нулевой сумме публикация происходит при одобрении, при положительной сумме после подтверждения чека. Старая ветка остаётся доступной. Разбор текста и редактирование проверять с обеими письменностями узбекского и русским.
3. **BLOCKED — полная приёмка.** Проверить в изолированном окружении авторизованные роли, настоящую доставку тестовому получателю, загрузку в Storage, отсутствие потерянных уведомлений, старые возвраты и оплату через защищённую страницу. Сверить повторные запросы двух одновременных клиентов. Проверить карту, каждую вкладку админки и Mini App на устройствах. Сравнить медиану и p95 для идентичного набора данных, холодного и прогретого запуска. Для ленты отдельно измерить серверную агрегацию. Для каталога проверить отложенное получение подробностей с учётом поиска, карты и модальных окон.
4. **BLOCKED — доступ.** Возобновить SSO Vercel для команды проекта и сверить действующий deployment, регион функций и настройки. Без измерения не перемещать БД и не менять тарифы.
5. **BLOCKED — Production SQL.** Только по отдельному согласованию, после сверки резервной копии и текущей схемы, выполнить по порядку 20261226120000_review_before_payment.sql → 20261226121000_localized_publication.sql. Не применять весь каталог миграций. Старый код не пишет review_first=true. Проверить права и определения функций. До SQL новый код выпускать нельзя.
6. **SKIPPED — выпуск.** После приёмки и разрешения на выпуск обновить main, дождаться READY, проверить маршруты, авторизацию и метрики без реальных платежей и сообщений. Не считать push в release публикацией.

## Восстановление

До поступления новых заявок оставить старый код или вернуть проверенную сборку 91f024d. Аддитивную схему сохранить. При сбое второй миграции восстановить определение mon_finish_review из первой. При сбое первой остановить выпуск и проверить журнал транзакции. Не удалять столбец, очередь отметок, заказы и историю. После появления новых заявок заморозить решения и подтверждения по review_first в операционном порядке, сверить заявки, резервы, чеки, объекты и файлы. Старый код не знает нового порядка, поэтому одного отката приложения недостаточно. Предпочтительно исправление вперёд с повторной проверкой Test.

---

# PLAN — Админ билдиришномалар маркази ва ҳафталик аналитика

Сана: 2026-12-15. Branch: `claude/angren-admin-notifications-analytics-52b52b`.

## 0. Ўрганилган ҳолат
- Админ: `src/app/admin/layout.tsx` (desktop юқори қатор + mobile юқори қатор), JWT cookie (`middleware.ts` + ҳар API'да сессия текшируви).
- Объектлар (Production): 25 та, ҳаммаси чоп этилган ва 10 кундан эски. Статуслар: draft / published / sold / rented / archived. Статус ўзгарган вақт базада ёзилмайди.
- Нарх: `currency` устунидаги асл валюта ҳақиқий (`USD` → `price_usd`, `UZS` → `price_uzs`); бир объектда нарх 0 (келишилган) — ўртачага кирмайди. Нарх тарихи: `property_price_history` (триггер 2026-11-29 дан ишлайди).
- Кўришлар: `analytics_events.property_view`. Мавжуд ҳисоблагич қоидаси (`/api/analytics`): бир сессия + бир объект 30 дақиқада 1 марта. Ҳафталик ҳисобот шу қоидада, сана бўйича ҳисобланади (`views_count` — умрбод сон, ҳафтага ажратиб бўлмайди).
- Рўйхатдан ўтиш: `customer_accounts` + `customer_identities`, `telegram_users_registry`, `profiles`. Битта одам бир неча жойда бўлиши мумкин → бирлаштирилади.
- Cron: Vercel (бепул), `CRON_SECRET` ишлаяпти.

## 1. Архитектура қарорлари
1. **Миграция керак эмас.** Билдиришномалар мавжуд жадваллардан ҳар сафар ҳисобланади; ҳар бирининг ўзгармас калити бор (`listing:<id>`, `order:<id>:<status>` …), шунинг учун такрорланмайди. Ўқилган/ўқилмаган ҳолати, статуслар журнали ва тайёр ҳисоботлар `app_settings` да (мавжуд `mutateAppSetting`, CAS) сақланади. Бу жадвалдан anon/authenticated фақат `cms_*` ва `site_settings` ни ўқий олади.
2. **«Объект сотилдими?»**: чоп этилганига 10 кун бўлган объект. Админ: сотувчига қўнғироқ / Telegram, «Sotildi» (ижара учун «Ijaraga berildi»), «Arxivga», «Hali sotuvda» — кейинги эслатма 10 кундан кейин.
3. **Статус журнали**: ҳар текширувда олдинги статуслар билан солиштирилади ва ўзгариш ёзилади — сотилган/ижарага берилганлар сони шундан.
4. **Ҳафта** — душанба–якшанба, Тошкент вақти. Cron ҳар куни 00:30 да ишлайди: охирги тугаган ҳафта ҳисоботи йўқ бўлса яратади (бир ҳафтага битта, қайта ёзилмайди). Cron ишламай қолса, админ марказни очганда яратилади.
5. **Нархлар**: гуруҳ = битим + объект тури + хона сони + валюта. Ўртача фақат ≥ 3 объектда чиқади; кам бўлса «маълумот етарли эмас» ва мавжуд объектларнинг ҳақиқий нархи (ўртача деб аталмайди). Ер: фақат `land`, 1 сотих нархи. Валюта алмаштирилмайди.
6. Пуллик сервис йўқ; янги npm пакет йўқ (диаграммалар HTML/SVG).

## 2. Вазифалар ва мезонлар
| # | Вазифа | Мезон |
|---|---|---|
| N1 | `src/lib/adminCenter/` — ҳафта, билдиришнома ва ҳисобот ҳисоби (соф функциялар) | Unit тестлар |
| N2 | Сервер: ўқиш, сақлаш, API (`/api/admin/notifications`, `/api/admin/weekly-report`), cron `/api/cron/weekly-report` | Сессиясиз 401; CRON_SECRET'сиз 401/503 |
| N3 | Қўнғироқ (desktop ва mobile ўнг юқорида), сон, ён панель: Хабарлар / Сотилдими? / Ҳафталик аналитика | Браузерда desktop ва mobile, UZ ва RU |
| N4 | Ҳисоб-китоб Production маълумотига мос | SQL (фақат ўқиш) билан солиштириш |
| N5 | `tsc`, `vitest`, `next build` | 0 хато |
| N6 | Commit, push, Vercel Production, live текширув | READY, эски функциялар ишлайди |
| N7 | `EXECUTION_REPORT.md` | PASS / FAIL / BLOCKED |

## 3. Тасдиқ керак бўладиган жойлар
- Production database миграцияси: **режада йўқ**.

## 4. Қўшимча (2026-12-16)
- N8: риелтор карточкасида тугмалар карточка ичида қолади — бажарилди.
- N9: «Монетизация → Чек»да чекни ўчириш ва тиклаш, миграциясиз; тўлов тарихи сақланади — бажарилди.

---

# PLAN — Telegram орқали заявка + Instagram Reels AI импорт

Сана: 2026-12-12. Branch: `claude/telegram-ai-object-import-650281`.

## 0. Ўрганилган ҳолат (қисқа)
- Бот: `src/app/api/telegram/webhook/route.ts` (Vercel serverless, webhook secret билан). Меню: `getTelegramWelcomePayload` / `getTelegramRegistrationSuccessPayload` (`src/lib/telegramServer.ts`) — 3 тугма (Mini App, Сайт, «Ariza qoldirish» → Mini App `?action=ariza`) + тил тугмаси.
- Рўйхатдан ўтиш: Contact Share, `contact.user_id === from.id` текшируви, телефон `telegram_users` + `app_settings.telegram_users_registry` да; `customer_accounts` RPC орқали. Блок: `isAccountBlocked()` (registry `status` ва `customer_accounts.status`).
- Сайт анкетаси (`MonetizedListingForm`, `validateListingPayload`): deal_type (sale/rent), property_type, location, description, rooms, area, price+currency, contact_name/phone, photos (≤10).
- Объект модели (админ редактор): `apartment`, `house_yard`, `land`, `commercial`, `new_build`, `other`; floor/total_floors, renovation (none/cosmetic/euro/designer), coordinates, polygon.
- Модерация: ариза → `createProperty({status:"draft"})` → админ редакторда қўлда чоп этади.
- Supabase: Production `gemozzkmoogjxtdwvepz`, Test `lesaumhlzjagrcfvjqqf` (миграциялар бир хил). Production миграцияси — фақат эгасининг тасдиғидан кейин; код миграциясиз схемада ҳам ишлаши шарт (schema probe).
- Локал бепул ресурслар: FFmpeg 9, faster-whisper 1.2.1 (large-v3 кэшда), Ollama (qwen3:4b-instruct), RTX 3050.

## 1. Архитектура қарорлари
1. **Категориялар** — фақат мавжуд модел: Hovli uy (`house_yard`), Kvartira (`apartment`), Yer uchastkasi (`land`), Tijorat obyekti (`commercial`), Yangi qurilish (`new_build`), Noturar obyekt (`other`). «Ijara» — категория эмас, битим тури (`deal_type=rent`) сифатида алоҳида сўралади.
2. **Ягона backend**: ҳамма импорт `listing_import_*` жадваллари ва SQL функциялари орқали; клиент (anon/authenticated) уларга умуман кира олмайди (RLS ёқилган, policy йўқ, grant олинган).
3. **Видео**: Instagram'дан видео расмий API орқали олинмайди (Meta API фақат ўз аккаунт медиасини беради; scraping тақиқланган). Шунинг учун URL сақланади, фойдаланувчидан Telegram орқали видео файл сўралади (≤20 MB — Bot API лимити, ≤3 дақиқа, mp4/mov/webm). Видео Telegram `file_id` сифатида сақланади (Supabase квотаси сарфланмайди).
4. **Оғир таҳлил Vercel'да эмас**: `scripts/ai-import-worker.mjs` (FFmpeg + faster-whisper + ихтиёрий Ollama). Асосий жой — бепул GitHub Actions (`.github/workflows/ai-import-worker.yml`): сайт видео навбатга тушганда уни ишга туширади, ҳар 3 соатда захира. Эгасининг компьютерида ҳам ишга тушириш мумкин. Vercel'да фақат енгил матн таҳлили.
5. **Provider-independent**: экстракция = қоидалар (ҳар доим) + ихтиёрий LLM (`AI_IMPORT_LLM=ollama|none`). Транскрипция: `faster-whisper|none`. Ихтиёрий Meta oEmbed текшируви — фақат `META_OEMBED_TOKEN` берилса.
6. **AI ҳеч қачон чоп этмайди**: «E’lonlar tizimiga o‘tkazish» фақат `status:"draft"` объект яратади; чоп этиш — мавжуд редакторда қўлда.
7. **Миграциясиз Production**: янги тугма ва бўлим `hasAiImportSchema()` probe орқали ёқилади; жадваллар йўқ бўлса эски меню ўзгармайди.

## 2. Вазифалар ва текшириш мезонлари
| # | Вазифа | Мезон |
|---|---|---|
| T1 | Миграция `20261212120000_ai_listing_imports.sql` (+ rollback, check) | Test базада қўлланади; check SQL (rollback билан) ўтади; anon/authenticated жадвалларни ўқий олмайди; дубликат URL unique index ишлайди |
| T2 | `src/lib/aiImport/core.ts` — URL аниқлаш, uz/ru экстрактор, merge, conflicts, unknown, fingerprint | Unit тестлар ўтади |
| T3 | Бот: янги тугма (uz/ru), рўйхатдан ўтиш/блок текшируви, тур → битим → анкета, Instagram URL ҳар қадамда, видео fallback, дубликат | Unit тестлар (fake IO/store); эски 3 тугма ва callback'лар ўзгармаган |
| T4 | Worker: Telegram'дан видео → FFmpeg кадрлар (сифат бўйича 2–3) → whisper → экстракция → қоралама; retry, log | Локал синтетик видеода dry-run ўтади |
| T5 | Админ «Avtomatik obyekt qo‘shish»: статус таблари, қоралама таҳрири, расм танлаш/ўчириш, харита, рад этиш, қайта таҳлил, draft объектга ўтказиш | build ўтади; UI desktop/mobile кўриниши текширилади |
| T6 | Тест/сифат: `tsc`, `vitest`, `next build` | 0 хато |
| T7 | Commit, push (`release/*` → `main` fast-forward), Vercel Production ҳолати, live текширув | Deploy READY, эски функциялар ишлайди |
| T8 | `EXECUTION_REPORT.md` | PASS/FAIL/BLOCKED/SKIPPED билан |
| T10 | Ботда янги суҳбат (эгаси лойиҳаси): ҳавола → маълумот овоз ёки матнда → «Men shunday tushundim» ✅/✏️ → фақат йўқ тур/битим/нарх сўралади → расм ёки видео → геолокация → админ. Овоз/матн — Gemini (бепул тариф). Тасдиқда видео Telegram каналга, сайтда «Uy video obzori» шу постга | Unit тестлар (Gemini stub); калитсиз ҳам ишлайди (матн — қоидалар); миграция керак эмас; калит қийматлари ҳеч қаерда йўқ |
| T11 | Эгаси сўради: видео каналга жойланмасин — видеодан фақат 3–4 та одамсиз расм; овоз пуллик хизматсиз матнга ўгирилсин. Gemini ва канал коди олиб ташланди; овозли хабарлар булутдаги бепул воркерда (faster-whisper) матнга ўгирилади, натижа сотувчига ботда ёзилади | Unit тестлар; компьютерда воркер синови (овоз + видео); миграция керак эмас; пуллик хизмат йўқ |
| T12 | Эгаси сўради (2026-12-13): сотувчи хоҳлаганидек ёзади ёки гапиради, бот фақат етишмаган мажбурий майдонларни сўрайди (нарх, манзил, хоналар, квартирада неччи қаватли бинонинг нечанчи қавати, ҳовли/ерда сотих ↔ m², ҳолати, сотув/ижара); тавсифни айтилганлардан ёзади; геолокация — харитадан танлаб; охирида ихтиёрий қўшимча маълумот, «✅ qabul qilindi» ва «🙏 Rahmat» → асосий меню; жавоб берилган саволлар ва қисқа жавоблар ўчирилади; рад этилганларни ўчириш; таҳлилдан кейин сотувчига хабар йўқ — фақат админ чоп этганда «saytga chiqdi» + Mini App тугмаси | Unit тестлар; харита саҳифаси браузерда; воркер синови (бир нечта овоз алоҳида); миграция керак эмас; пуллик хизмат йўқ |
| T13 | Эгаси сўради (2026-12-13, экран ёзуви): админ панел телефонда тўлиқ кўринсин — Монетизация ички рўйхати чап менюда чиқмасин; «Объекты» телефонда карточка; кесилган тугма қаторлари ўралсин; «Пользователи»/«Лиды» карточка; меню саҳифа устида | Браузерда 390 px ва 1280 px; 20 та админ саҳифа автоматик текширилди; unit тест; build |
| T14 | Эгаси сўради (2026-12-13): «Ближайшая инфраструктура» (1 км ичидаги кафе, дорихона, мактаб…) баъзан чиқади, баъзан юкланиб йўқолади — ишончли ишласин | Сабаб топилди (ташқи Overpass серверлари банд/бузуқ, бўш жавоб кэшланади); Ангрен жойлари сайт ичида; unit тестлар; браузер; жонли API вақти |
| T15 | Эгаси сўради (2026-12-13): каналдан ўчирилган пост учун «Канал» тугмаси ёниқ қолмасин; канал/бот пост форматини чиройли қилиш (қалин сарлавҳа, тавсиф, манзил, нарх, тугмалар) | Telegram'да постни текшириш (`editMessageReplyMarkup`), ўчирилганини белгидан чиқариш; HTML формат; unit тестлар; жонли рўйхат |
| T9 | Булутда таҳлил: GitHub Secrets (3 та), Vercel `AI_IMPORT_GITHUB_TOKEN` (фақат Actions RW) + `AI_IMPORT_GITHUB_REPO`, redeploy, workflow ишга тушиши, «Запросить видео» → ботга видео → черновик | Secrets мавжуд; сайтдан ишга тушиш 204; workflow `pending` → таҳлил → «Черновик готов»; калит қийматлари код/git/лог/ҳисоботда йўқ |

### T9 ҳолати (2026-12-12)
| Қадам | Ҳолат |
|---|---|
| GitHub Secrets (3 та) | PASS |
| Fine-grained PAT (эгаси яратди) | PASS |
| Vercel `AI_IMPORT_GITHUB_TOKEN`, `AI_IMPORT_GITHUB_REPO` + redeploy | PASS |
| Workflow ишга тушади; `pending=0` да оғир қадамлар skipped | PASS |
| «Запросить видео» → ботга видео → булутда таҳлил → «Qoralama tayyor» | PASS |
| Ўзбекча нутқ (тил аниқлаш + оғзаки ёзув тузатилди) | PASS — тур, хона, нарх, таъмир, телефон, 3 кадр |
| Қават/манзил/майдон овоздан | BLOCKED (қисман) — whisper сўзни бузади, админ тўлдиради |
| Эълон расмлари одамсиз (YOLOX-nano, бепул) | PASS — жонли видеода 3 та одамсиз кадр |

Батафсил: `EXECUTION_REPORT.md`, 6.1-бўлим.

### T10 ҳолати (2026-12-12)
| Қадам | Ҳолат |
|---|---|
| Янги суҳбат (ҳавола → маълумот → тасдиқ → медиа → геолокация → админ) | PASS — 32 unit тест |
| Gemini ёрдамчиси (овоз/матн → майдонлар, модель захираси) | Олиб ташланди (T11): эгаси пуллик деб рад этди |
| Калитсиз режим (матн — қоидалар, овозга «матн ёзинг») | PASS |
| Тасдиқда видео каналга, сайтга пост ҳаволаси | Олиб ташланди (T11): эгаси керак эмас деди |
| Миграция | Керак эмас (`step` устунида CHECK йўқ) |

Батафсил: `EXECUTION_REPORT.md`, 6.2-бўлим.

### T11 ҳолати (2026-12-12)
| Қадам | Ҳолат |
|---|---|
| Овоз → матн бепул (булутдаги воркер, faster-whisper large-v3), бир нечта овоз битта матнга | PASS — компьютерда синов: 2 та овоз (wav + ogg/opus) → тур, битим, нарх, хона, майдон, қават, таъмир |
| Ботда овоз кутилмайди: қабул қилинади → расм/видео → геолокация; таҳлилдан кейин бот «Men shunday tushundim» ёзади | PASS — unit тестлар (33 та суҳбат тести). T12: таҳлилдан кейинги хабар олиб ташланди |
| Видеодан 3–4 та одамсиз расм | PASS — компьютерда синов: 22 сониялик Reel'дан 4 та одамсиз кадр |
| 20 MB / 3 дақиқадан катта видео | Рад этилади (бот уни юклаб ололмайди — Telegram чеклови), қисқароқ видео ёки расм сўралади |
| Видео каналга, Gemini | Олиб ташланди |
| Жонли синов (ботга ҳақиқий овоз) | BLOCKED — эгасининг Telegram'идан овоз юбориш керак |

Батафсил: `EXECUTION_REPORT.md`, 6.3-бўлим.

### T12 ҳолати (2026-12-13)
| Қадам | Ҳолат |
|---|---|
| Мажбурий майдонлар турига қараб, фақат етишмагани сўралади (тур/битим/валюта/таъмир — тугмалар) | PASS — unit тестлар |
| Сотих ↔ m² (1 сотих = 100 m²), «4/9» бир жавобда | PASS — unit тестлар |
| Тавсиф айтилганлардан (газ, сув, мебель, мактаб, мўлжал, ҳужжатлар…), ўйлаб топилмайди, админ матни устун | PASS — unit тестлар; воркер синовида ҳам ёзилди |
| Овоз суҳбат пайтида бепул воркерда матнга, бот кутади ёки «Kutmasdan davom etish» | PASS (код, unit тест); жонли синов BLOCKED — эгасининг Telegram'и керак |
| Харитадан нуқта танлаш (Mini App `/tg/joylashuv`) | PASS — браузерда: харита, нуқта, тугма; Telegram ташқарисида огоҳлантириш |
| Қўшимча маълумот, «qabul qilindi», «🙏 Rahmat» → асосий меню | PASS — unit тестлар |
| Ёзишмалар тозаланади (саволлар ва қисқа жавоблар ўчади; файл, овоз, тавсиф қолади) | PASS — unit тестлар |
| Рад этилганларни ўчириш (биттасини ёки ҳаммасини, расмлари билан) | PASS (код, tsc, build); админ UI жонли кўрилмади |
| Таҳлилдан кейин сотувчига хабар йўқ; чоп этилганда «saytga chiqdi» + Mini App тугмаси | PASS (код); жонли синов BLOCKED — ҳақиқий ариза чоп этилиши керак |

Батафсил: `EXECUTION_REPORT.md`, 6.4-бўлим.

## 3. Тўхтаб тасдиқ сўраладиган жойлар
- Production Supabase миграцияси (T1 Production қисми).
- Ҳар қандай пуллик сервис (режада йўқ).
- Маълумот ўчириш (режада йўқ; медиа «ўчириш» — soft delete).

## 2026-12-24 — Telegram bot application parity
- Replace the new "Telegram orqali ariza qoldirish" entry with a native, bilingual guided application matching the current website form: deal/type, address, rooms, area, currency/price, description, photos, contact and preferred channel, optional stickers/promo and confirmation.
- Keep the normal Mini App button and existing in-progress AI import sessions working. Reuse the existing private session table (no migration), verified Telegram identity, private photo storage, submission validation and the simple pricing RPC. The same admin moderation queue and payment page must receive the result.
- Enforce account status, one-time free eligibility, server-side pricing, explicit confirmation, idempotency and session concurrency. Do not create production test applications or touch existing data.
- Verify both languages, invalid/stale inputs, optional fields, free and paid outcomes, and the production build before reporting deployment status.


## Telegram native listing checkout — 2026-12-26
- PASS — Deploy the short text form, scope checkout to server-marked bot submissions, test review and settlement on Test before Production.
- PASS — Apply tested SQL after fixing missing rooms. Compare deployed functions and grants. Preserve website and Mini App routing.
- SKIPPED — Live customer checkout, actual transfer and Telegram delivery. Monitor the first authorized application without submitting synthetic Production data.
- Recovery — Keep the new columns and snapshots. If a rollback is needed, pause new bot intake first and reconcile all open bot checkouts and paid sticker orders before restoring older functions.
