# EXECUTION REPORT — Telegram орқали заявка + Instagram Reels AI импорт

Сана: 2026-12-12 · Режа: `PLAN.md` · Ҳолатлар: **PASS / FAIL / BLOCKED / SKIPPED**

## 1. Қисқа хулоса

- Код тайёр, тестлардан ўтди, `main`'га push қилинди (Production deploy — 6-бўлимда).
- **Production базага миграция эгасининг тасдиғи билан қўлланди** (2026-12-12, чатда «Ҳа, қўлла»).
  Бот тугмаси ва админ бўлими энди ёқиқ. Видео таҳлили учун worker компьютерда ишга туширилиши керак (9-бўлим).
- Харажат: **0** (пуллик сервис, API, обуна, VPS ишлатилмади).
- AI ҳеч нарсани чоп этмайди: админ «E’lonlar tizimiga o‘tkazish» босганда ҳам объект фақат
  **қоралама (draft)** бўлиб яратилади; чоп этиш — мавжуд объект муҳарририда қўлда.

## 2. Бажарилган ишлар

| # | Вазифа | Ҳолат | Изоҳ |
|---|---|---|---|
| 1 | Ўрганиш + `PLAN.md` | PASS | Бот, сайт формаси, Supabase, админ, Vercel, тестлар ўрганилди |
| 2 | Ботда янги тугма | PASS | «📲 Telegram orqali ariza qoldirish» / «📲 Оставить заявку через Telegram» — тил қаторидан олдин; эски 3 тугма ва callback'лар ўзгармаган |
| 3.1 | Рўйхатдан ўтиш / блок | PASS | Рўйхатдан ўтмаган → Contact Share (`contact.user_id === from.id`); блокланган (бот реестри ёки мижоз аккаунти) → рад |
| 3.2 | Объект тури | PASS | Фақат сайт категориялари: apartment, house_yard, land, commercial, new_build, other; битим: сотув / ижара |
| 3.3 A | Анкета | PASS | Нарх+валюта, хона, майдон (ер — сотих), қават/қаватлар, таъмир, манзил, геолокация, телефон, изоҳ, расм/видео; ер учун хона/қават сўралмайди; ўтказиб юбориш мумкин |
| 3.3 B | Instagram ҳавола ҳар қадамда | PASS | Анкета тўхтайди; job (source=instagram) фойдаланувчи ва Telegram аккаунтига боғланади; асл URL, тур, шу пайтгача жавоблар сақланади; келишилган жавоб юборилади; қолган майдонлар мажбур қилинмайди |
| 4 | AI импорт (worker) | PASS (локал) | Telegram видео → FFmpeg → faster-whisper (нутқ) → 12 номзод кадрдан сифат бўйича 2–3 та → қоидалар (uz/ru) + ихтиёрий локал Ollama (далил матнда бўлмаса — олинмайди) → қоралама: confidence, unknown, conflicts |
| 5 | Админ «Avtomatik obyekt qo‘shish» | PASS (stub маълумот билан) | Статус таблари (янги, кутилмоқда, таҳлилда, тайёр, хатолик+retry, рад, ўтказилган), форма, расмлар, URL, Telegram маълумоти, матн, unknown, confidence, харита, қайта таҳлил, рад, draft'га ўтказиш |
| 6 | База ва хавфсизлик | PASS (Test) | 5 янги жадвал, ҳеч бир мавжуд жадвал ўзгармайди; RLS ёқиқ, сиёсат йўқ, anon/authenticated'да ҳеч қандай ҳуқуқ йўқ; хусусий bucket; дубликат URL/файл/видео; retry; лог |
| 7 | Фақат бепул | PASS | 8-бўлимга қаранг |
| 8 | Тестлар | PASS | 7-бўлимга қаранг |
| 9 | Git / deploy | 6-бўлимга қаранг | |
| 10 | Ҳисоботлар | PASS | Фақат `PLAN.md` ва `EXECUTION_REPORT.md` |

## 3. Ўзгарган файллар

Мавжуд (кичик, орқага мос ўзгаришлар):
- `src/lib/telegramServer.ts` — янги тугма қатори (фақат база тайёр бўлса), welcome/registration меню.
- `src/app/api/telegram/webhook/route.ts` — `tg_ariza`/`tgi:` callback'лари, рўйхатдан кейин давом, анкета хабарлари.
- `src/app/admin/layout.tsx` — менюда янги бўлим.
- `package.json` — `ai-import:worker` скрипти.

Янги:
- `src/lib/aiImport/` — `core.ts` (URL, экстрактор, merge, дубликат, draft), `intake.ts` (анкета ҳолат машинаси),
  `botTexts.ts`, `store.ts`, `schema.ts`, `telegramIntake.ts`, `admin.ts`.
- `src/app/api/admin/ai-import/` — рўйхат, деталь/сақлаш/амаллар, медиа прокси.
- `src/app/admin/ai-import/page.tsx` — админ саҳифаси.
- `scripts/ai-import-worker.mjs`, `scripts/ai-import/transcribe.py` — локал worker.
- `supabase/migrations|rollback|checks/20261212120000_ai_listing_imports*.sql`.
- `tests/unit/aiImportCore.test.ts`, `aiImportIntake.test.ts`, `aiImportMenu.test.ts`.

## 4. Миграция ҳолати

| Муҳит | Ҳолат |
|---|---|
| Test (`lesaumhlzjagrcfvjqqf`) | **Қўлланган** (3 қадамда: `ai_listing_imports`, `..._append_media`, `..._plain_unique_indexes`). Check SQL'нинг 3 блоки ўтди (ҳаммаси rollback). |
| Production (`gemozzkmoogjxtdwvepz`) | **ҚЎЛЛАНДИ** (эгасининг тасдиғи билан): `20261211214233_ai_listing_imports` (файл: `20261212120000_ai_listing_imports.sql`, ўзгаришсиз). Олдин: янги объектлар йўқ, `customer_accounts.id` uuid, `properties.id` varchar, `check_rate_limit(p_key, p_max, p_window_seconds)` бор. Кейин: 5 жадвал, 3 unique индекс, RLS ёқиқ, сиёсат 0, anon/authenticated'да жадвал ва функция ҳуқуқи йўқ, `listing-imports` bucket хусусий, 6 функция танаси Test билан бир хил (md5), қатор 0. Security advisor: янги WARN/ERROR йўқ. Runtime хато 0. |

- Production учун битта файл: `supabase/migrations/20261212120000_ai_listing_imports.sql`.
  У Test'да вақтинчалик `qa_mig` схемасига тоза ҳолда қўлланиб, Test'даги натижа билан солиштирилди:
  устунлар, индекслар, триггерлар, constraint'лар бир хил; 6 функция танаси бир хил (бўш қаторлардан
  ташқари); 5 жадвал, RLS ёқиқ, anon/authenticated ҳуқуқи йўқ. Ҳаммаси rollback қилинди.
- Rollback: `supabase/rollback/20261212120000_ai_listing_imports.down.sql`.
- Test'да қолган изоҳ: олдинги partial индекслар `*_partial_old` номи билан Test'да қолди
  (`listing_import_jobs_shortcode_partial_old`, `listing_import_media_job_file_partial_old`,
  `listing_import_media_storage_partial_old`). Production'га тегишли эмас; рухсатсиз ўчирилмади.
- Supabase security advisor (Test): янги жадваллар фақат INFO «RLS enabled, no policy» (мақсадли:
  фақат сервер ишлайди, мавжуд жадваллар каби). Янги WARN/ERROR йўқ.

## 5. Воситалар ва нарх

| Восита | Нима учун | Нарх |
|---|---|---|
| Telegram Bot API (мавжуд бот) | анкета, файл (`getFile`, ≤20 МБ) | 0 |
| Supabase (мавжуд лойиҳа) | жадваллар, хусусий bucket | 0 |
| Vercel (мавжуд лойиҳа) | веб, webhook, админ; оғир видео иши YO‘Q | 0 |
| FFmpeg / ffprobe 9.0.2 | аудио, кадрлар, сифат баҳоси | 0 |
| faster-whisper large-v3 (локал, CPU int8) | нутқни матнга | 0 |
| Ollama `qwen3:4b-instruct` (локал, ихтиёрий) | матндан майдонлар (далил текширувли) | 0 |
| Meta oEmbed (ихтиёрий, `META_OEMBED_TOKEN`) | расмий API орқали пост матни | 0 |

**Жами: 0.**

## 6. Commit ва deploy

| Нима | Қиймат | Ҳолат |
|---|---|---|
| Commit | `188597cd683446d3164ea7fd68dc784d29025210` | push: ветка, `release/telegram-ai-import`, `main` (fast-forward) |
| Production deploy | `dpl_7FpC3KmSrAspaGUPYLdtArbJYKFx` | **READY**, `angrenestate.uz` шу deploy'га уланган (build ≈ 83 с) |
| Live текширув | angrenestate.uz | PASS: бош саҳифа 200; webhook GET 200, secret'сиз POST 401; `/admin/ai-import` → логинга; `/api/admin/ai-import` 401; охирги 1 соатда runtime хато 0 |

Ҳисобот commit'и `4c06aad` (фақат ҳужжат) — deploy `dpl_9crDRatKwwCE1bjsfqFNKme57aSy` **READY**, `angrenestate.uz` унга уланган.
Миграциядан кейин live: бош саҳифа 200, webhook 200, админ ҳимояланган, runtime хато 0.

**Эски хато тузатилди (эгасининг рухсати билан):** ботдаги «Перейти на сайт» тугмаси
`https://angrenestate.uz/uz` ва `/ru` га олиб борарди — сайтда бундай саҳифа йўқ эди, 404 (бу
`3bca4ce`да ҳам бор эди). Тугма ўзгармади; сайтга редирект қўшилди (`next.config.mjs`):
`/uz` → `/?lang=uz`, `/ru` → `/?lang=ru` (307, бошқа параметрлар сақланади). Олдин юборилган
хабарлардаги ҳаволалар ҳам тузалди. Тест: `languageRedirects.test.ts`; локал браузерда `/ru` — русча,
`/uz` — ўзбекча очилди. Commit `0a59250`, deploy `dpl_5oJrLAM3q6Vu468AdYPuotSAQecT` **READY**. Live: `/uz` → 307 `/?lang=uz` → 200, `/ru` → 307 `/?lang=ru`; бош саҳифа, webhook, админ — ўзгаришсиз; runtime хато 0.

**Жонли синовда топилган камчилик тузатилди:** эгаси ботга фақат Instagram ҳаволасини юборди.
Заявка админга келди, лекин майдонлар бўш эди: видео йўқ, ҳаволадан эса видеони олиб бўлмайди.
Ботнинг видео сўрови «ихтиёрий» деб ёзилгани учун видео юборилмади. Тузатиш (`34f6f23`, `26ceade`):
- бот видео автоматик тўлдириш учун кераклигини аниқ айтади;
- админ ойнасида «Видео нет — поэтому поля пустые» изоҳи ва «Запросить видео» тугмаси бор:
  бот фойдаланувчидан шу объект видеосини сўрайди, кейинги видео шу заявкага қўшилиб таҳлил навбатига тушади;
- бошқа заявка тўлдираётган фойдаланувчи бўлинмайди (409), хабар етмаса кутиш ҳолати қолмайди (502);
- видеосиз якунлаш ва ҳар бир сўров логга ёзилади.

Тест: 5 та янги тест (`aiImportIntake.test.ts`); локал UI'да (stub) тугма, «сўров юборилди» ва «банд» хатоси текширилди.
Deploy `dpl_2PArJSHckhL5DxDUpbnH2hDVXysP` **READY** (`angrenestate.uz`). Live: бош саҳифа 200, webhook 200, админ → login, `request_video` админсиз → 401; runtime хато 0.

**Видео таҳлили булутга ўтказилди (эгаси сўрови билан):** компьютерсиз, бепул GitHub Actions'да.
Commit `a2eefb9`:
- `.github/workflows/ai-import-worker.yml` — ўша worker'ни GitHub'нинг бепул серверида ишга туширади:
  ffmpeg + faster-whisper, модель ишга тушишлар орасида сақланади. Ишга тушириш фақат қўлда/сайтдан
  (`workflow_dispatch`) ва ҳар 3 соатда захира (`schedule`); `pull_request`/`push` йўқ, `contents: read`.
  Махфий калитлар қўйилмаган бўлса, ҳар бир ишга тушиш биринчи қадамда «созланмаган» деб тўхтайди.
- Сайт видео навбатга тушганда (ботдан видео, админнинг қайта таҳлили) workflow'ни ишга туширади,
  агар Vercel'да `AI_IMPORT_GITHUB_TOKEN` бўлса. Натижа заявка логига ёзилади
  (`worker_started` / `worker_start_failed`). Токен бўлмаса, ҳеч нарса ўзгармайди.
- Worker: `--pending` (навбат бўш бўлса оғир ўрнатиш бўлмайди), `--max-minutes`, булут логларида нутқ матни ёзилмайди.
- Текширув: 10 та янги тест; булут ишини локал тақлид қилиш (фақат workflow оладиган файллар ва
  алоҳида ўрнатилган Supabase клиенти) — `--pending` ишлади, синов видеоси (22.7 с)дан
  apartment/sale/euro/55000 USD/3 хона/75 м²/4/9 қават, 3 кадр. GitHub'нинг ўзида ишга тушиш —
  калитлар қўйилгандан кейин (9-бўлим).
- Бепул лимит: репозиторий очиқ (workflow файли GitHub'да кирмасдан очилади — 200), очиқ репозиторийда
  GitHub Actions дақиқалари чекланмаган. Ёпиқ қилинса — ойига 2000 дақиқа (видео бошига тахминан 3–7, бўш
  захира текшируви тахминан 1 дақиқа); лимит тугаса пул ечилмайди, таҳлил ой охиригача тўхтайди.
  Очиқ репозиторийда ишга тушиш логлари ҳам очиқ: шунинг учун worker булутда нутқ матнини ёзмайди
  (фақат job id, майдон номлари, кадр вақтлари, хато матни). 60 кун репозиторийда ўзгариш бўлмаса,
  GitHub жадвал бўйича ишга тушишни ўчиради (сайтдан ишга тушириш ишлайверади).
- Deploy `dpl_B8cE7STPkEBhxHPLMH4eCmBezFXf` **READY**. Live: бош саҳифа 200, webhook 200, админ → login,
  админ API рухсатсиз → 401; runtime хато 0. Workflow `main`да.

## 7. Тест натижалари

Умумий: `tsc --noEmit` — 0 хато · `vitest run` — **199 passed, 7 skipped** (skipped — Test базасиз
интеграция тестлари, олдиндан бор) · `next build` — PASS (2 марта, охирги ўзгаришдан кейин ҳам) ·
lint — **SKIPPED** (лойиҳада lint скрипти йўқ; `next build` ичидаги type-check ўтди).

| # | Талаб | Ҳолат | Қандай текширилди |
|---|---|---|---|
| 1 | Эски тугмалар ишлайди | PASS | `aiImportMenu.test.ts`: эски 3 тугма ва callback'лар айнан бир хил; база йўқ бўлса меню умуман ўзгармайди |
| 2 | Янги тугма кўринади | PASS | ўша тест: янги қатор тил қаторидан олдин, uz/ru матн |
| 3 | Рўйхатдан ўтмаган блокланади | PASS | `aiImportIntake.test.ts` «unregistered user…», «blocked users…» |
| 4 | Телефон текшируви | PASS | «continues after the phone is verified»; webhook'да `contact.user_id` текшируви |
| 5 | Тур танлаш | PASS | «asks the site's categories…» |
| 6 | Анкета | PASS | «collects an apartment», «land skips rooms…», «stale button…», формат/ҳажм чеклови |
| 7 | IG URL аниқланади | PASS | `aiImportCore.test.ts` reels/p/share, stories/profile рад |
| 8 | URL анкетани тўхтатиб job яратади | PASS | «stops the questions, saves the link and answers…» + Test SQL |
| 9 | Видео сақланиб навбатга тушади | PASS | «a video sent afterwards…», «…before the link…» + SQL (claim/complete/fail/requeue/stale lock) |
| 10 | AI маълумоти қораламада | PASS | worker dry-run (22.7 с синтетик Reels, рус нутқ): apartment/sale/euro/55000 USD/3 хона/75 м²/4/9 қават/6-mavze, 3 кадр; 16 core тест |
| 11 | Дубликатлар | PASS | бир хил ҳавола (unique index + тест), бир хил файл (job ичида), бир хил видео (бошқа job'да — белги), репост (fingerprint/ўхшашлик) |
| 12 | Админ харита нуқтаси | PASS | локал UI (stub): «Foydalanuvchi yuborgan nuqta» → сақлашда `latitude/longitude` юборилди |
| 13 | Админсиз чоп этилмайди | PASS | `draftToPropertyInput` доим `status: "draft"`; конверт тасдиқ сўрайди; worker фақат қоралама ёзади |
| 14 | RU/UZ | PASS | бот («speaks Russian…») ва админ UI (RU режимида кўрилди) |
| 15 | Desktop / mobile / Telegram UI | PASS / BLOCKED | Desktop ва 375 px mobile — горизонтал scroll йўқ, тугмалар ўралади. Жонли Telegram E2E — BLOCKED (8-бўлим) |

Production'да сохта эълон, тўлов ёки фойдаланувчи яратилмади. Test'даги барча сценарийлар rollback.

## 8. BLOCKED ва бепул қилиб бўлмайдиганлар

| Нима | Сабаб | Кейинги бепул вариант |
|---|---|---|
| Instagram видеосини ҳаволадан юклаш | Рухсат этилган бепул API йўқ; scraping тақиқланган | Ҳавола + Telegram'дан видео fallback (бот сўрайди, админ «Запросить видео» билан қайта сўрайди); пост матни — Meta oEmbed (расмий, бепул токен) ёки админ матнни қўлда қўяди |
| Жонли Telegram E2E | Тест бот йўқ, Telegram MCP уланмади; бот тугмаларини мен боса олмайман | Ўз аккаунтингиздан 1 та синов: `/start` → янги тугма → анкета; кейин админда «Rad etish» |
| Worker'нинг Telegram токени | Локал `D:\angren-estate\.env.local`да `TELEGRAM_BOT_TOKEN` йўқ (`--check`: MISSING); Vercel'даги махфий қийматни рухсатсиз очмадим | Токенни (BotFather ёки Vercel) `.env.local`га ўзингиз қўшасиз |
| Test базада интеграция тестлари | Локалда Test service-role калити йўқ | SQL сценарийлари Test'да MCP орқали (ўтди) |
| GPU (CUDA) | `cublas64_12.dll` йўқ | CPU int8 ишлайди (21 с видео ≈ 36 с); бепул CUDA 12 runtime ўрнатилса тезлашади |
| Кадрдан матн/расм таҳлили (OCR/vision) | Локал vision модел йўқ; юклаш рухсат талаб қилади | Ollama vision модели (бепул) — юклашга рухсат берсангиз |
| Доимий worker | VPS йўқ (талаб бўйича) | ✅ GitHub Actions (бепул) — 9-бўлим; ёки ўз компьютерингизда `npm run ai-import:worker -- --loop` |

## 9. Ишга тушириш (тасдиқдан кейин)

1. ✅ Production'га миграция қўлланди (бот ва админ 30 с ичида ўзи ёқилади).
2. Worker компьютерда (`.env.local`да мавжуд `SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`):
   `npm run ai-import:worker -- --check`, кейин `npm run ai-import:worker -- --loop`.
   2026-12-12 ҳолати: ffmpeg, ffprobe, faster-whisper, Supabase (Production) — ok; `TELEGRAM_BOT_TOKEN` — йўқ.
   Worker ишламаса, видеоли аризалар «Tahlil kutilmoqda» ҳолатида туради (йўқолмайди).
   Ихтиёрий: `WHISPER_DEVICE=cpu`, `WHISPER_MODEL`, `AI_IMPORT_LLM=ollama`, `OLLAMA_MODEL`, `META_OEMBED_TOKEN`.
3. **Булутда таҳлил (GitHub Actions, тавсия этилади)** — бир марта:
   1. GitHub → репозиторий → Settings → Secrets and variables → Actions → «New repository secret», учта:
      `SUPABASE_URL` (Production лойиҳа манзили), `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Project
      Settings → API keys), `TELEGRAM_BOT_TOKEN` (@BotFather).
   2. GitHub → Settings (профиль) → Developer settings → Personal access tokens → Fine-grained tokens →
      «Generate new token»: Repository access — фақат шу репозиторий; Permissions → Actions — «Read and write».
      Бошқа рухсат керак эмас.
   3. Vercel → лойиҳа → Settings → Environment Variables (Production): `AI_IMPORT_GITHUB_TOKEN` = шу токен.
      Кейин Redeploy (янги қиймат фақат янги deploy'да ишлайди).
   4. Текшириш: GitHub → Actions → «AI import worker» → «Run workflow». Навбат бўш бўлса `pending=0` билан тез тугайди.
      Кейин админда «Запросить видео» → ботга видео → бир неча дақиқада «Черновик готов».
4. Фавқулодда ўчириш: Vercel'да `TELEGRAM_INTAKE_DISABLED=1` — янги тугма ва анкета ўчади, қолгани ишлайди.
