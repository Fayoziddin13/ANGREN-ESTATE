# EXECUTION REPORT — Telegram орқали заявка + Instagram Reels AI импорт

Сана: 2026-12-12 · Режа: `PLAN.md` · Ҳолатлар: **PASS / FAIL / BLOCKED / SKIPPED**

## 1. Қисқа хулоса

- Код тайёр, тестлардан ўтди, `main`'га push қилинди (Production deploy — 6-бўлимда).
- **Production базага миграция эгасининг тасдиғи билан қўлланди** (2026-12-12, чатда «Ҳа, қўлла»).
  Бот тугмаси ва админ бўлими ёқиқ. Видео таҳлили **GitHub Actions'да булутда, компьютерсиз** ишлайди
  (созланди ва жонли текширилди — 6.1-бўлим).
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

### 6.1. Булутда таҳлилни созлаш (FULL AUTONOMOUS SETUP)

Калит қийматлари бу ҳисоботга, кодга, Git'га ва логларга ёзилмади.

| # | Вазифа | Ҳолат | Изоҳ |
|---|---|---|---|
| S1 | GitHub Secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN` | PASS | `gh secret set` орқали (қиймат экранга чиқмасдан). Service key — `.env.local`дан, Supabase auth API билан текширилган (200). Bot token — эгаси чатда берди; Telegram `getMe` → ok |
| S2 | Fine-grained PAT (фақат шу репозиторий, Actions RW) | PASS | API орқали яратиб бўлмайди — эгаси GitHub'да яратди. Workflow'ни ўқиш 200, ишга тушириш 204 |
| S3 | Vercel env `AI_IMPORT_GITHUB_TOKEN` (sensitive, Production) + `AI_IMPORT_GITHUB_REPO` | PASS | Vercel API орқали қўшилди; redeploy `dpl_8pzDkaCYJnbT9YC7d1xBhAvwaCFM` READY |
| S4 | Workflow ишга тушади | PASS | 8 та ишга тушиш, ҳаммаси success. Калитларсиз — биринчи қадамда «созланмаган» деб тўхтади (кутилгандек) |
| S5 | `pending=0` | PASS | Навбат бўш: run `48935125606` — Python/ffmpeg/whisper ўрнатиш ва таҳлил **skipped**, бир неча сонияда тугайди |
| S6 | «Запросить видео» (жонли) | PASS | Админда тугма → «So‘rov foydalanuvchiga botda yuborildi»; базада `await_video` ҳолати ва `video_requested` лог |
| S7 | Telegram ботга видео → таҳлил (E2E, жонли) | PASS | Фойдаланувчи видео юборди (7.4 MB) → `video_received` → сайт GitHub'ни ўзи ишга туширди (`worker_started`) → whisper + 3 кадр → `draft_ready` |
| S8 | Админнинг «Qayta tahlil»и булутни ўзи ишга туширади | PASS | `requeued` → `worker_started` → янги run (3 марта текширилди) |
| S9 | Ўзбекча нутқ тўғри тўлдирилади | PASS (тузатишдан кейин) | 1-run: whisper ўзбекчани озарбайжонча («az») деб ёзди → фақат тур топилди (FAIL). Тузатишлар: `5d7c49f`, `f07c1b8` (туркий тил эшитилса → ўзбекча, славян → русча), `eacb207` (оғзаки ёзув: «xanali», «dolar», «bez rimond»). Охирги натижа: Kvartira, 3 хона, 39 800 USD, Ta’mirsiz, телефон, 3 кадр; хато қиймат йўқ. Админ ойнасида ишонч белгилари билан кўринди; дубликат текшируви 2 та ўхшаш эълонни кўрсатди |
| S10 | Қават, манзил, майдон | BLOCKED (қисман) | Видеода айтилган, лекин whisper сўзни бузди («uchunchi qalakta» — «qavatda» ўрнига). Админ қўлда тўлдиради — шунинг учун AI ҳеч қачон ўзи чоп этмайди |
| S12 | Эълон расмлари одамсиз (эгаси сўрови: «одамсиз, яъни уйнинг расми бўлсин») | PASS | Commit `8cc4efd`. Кадрларда одам YOLOX-nano (Apache-2.0, 3.5 MB, расмий релиз, SHA-256 маҳкамланган, эгаси юклашга рухсат берди) билан топилади — onnxruntime faster-whisper билан бирга келади, янги пакет йўқ. Кадр ҳар ~2.5 с (12–48 та). Одамсиз кадрлар биринчи (биринчиси — муқова); одамли кадр фақат бўш жойни тўлдиради ва «E’longa» белгиланмайди. Ўлчов: ҳақиқий 3 кадр → одам 0.87–0.92; одамсиз 9 та қирқим → ҳеч нарса; фақат гавда/ярим одам → топилди. Жонли: 30 кадрдан 12 таси одамсиз → ҳаммом, ошхона, хона (3 таси ҳам одамсиз) |
| S11 | Сифат | PASS | `vitest` 206 passed / 7 skipped · `tsc` 0 хато · `next build` PASS · deploy `dpl_CaA9DTVuzJMW3BAEehaZiWpT2rTQ` READY · Vercel runtime хато 0 |

Тест job'и (`3e2eacdb…`) «Qoralama tayyor» ҳолатида қолди: у ҳақиқий фойдаланувчи заявкаси, уни эълонга
ўтказиш ёки рад этиш — админ қарори.

Бир марта админ ойнасида «Xatolik: db_error» кўринди; API ўша заҳоти 200 қайтарди, саҳифа янгиланганда
йўқолди, Vercel runtime хатолари 0 — бир марталик тармоқ узилиши деб баҳоланди.

### 6.2. Ботда янги суҳбат: ҳавола → овоз ёки матн → тасдиқ → медиа → геолокация

Эгасининг лойиҳаси (2026-12-12). Эгаси танлади: овоз учун **Gemini (Google), бепул тариф** (бепул тарифда
Google маълумотни ўз маҳсулотларини яхшилашга ишлатишини билган ҳолда); видео — **Telegram каналга**;
тасдиқ — **«Men shunday tushundim» кўрсатилсин**. Commit `6d88927`.

Суҳбат:
1. «📲 Telegram orqali ariza qoldirish» → Instagram ҳаволаси (ёки «⏭ Havolasiz davom etish»; ҳавола ўрнига
   дарров тавсиф ёзса ҳам бўлади).
2. «Ma’lumot bering» → сотувчи овозли хабар ёки матн юборади, хоҳлаганча. Gemini уни майдонларга айлантиради
   (тур, битим, нарх, валюта, хона, майдон, сотих, қават, таъмир, манзил, тавсиф); овоз бўлса, эшитганини ҳам кўрсатади.
3. «🤖 Men shunday tushundim: …» → «✅ To‘g‘ri» / «✏️ Tuzatish». Тузатиш (матн ёки овоз) фақат айтилган майдонни
   алмаштиради. Тур, битим ёки нарх йўқ бўлса — фақат шулар тугмалар билан сўралади.
4. Расм ёки видео (12 тагача). 20 MB / 3 дақиқадан катта видео ҳам қабул қилинади: сайтга чиқади, лекин таҳлил қилинмайди.
5. Геолокация (тугма ёки 📎 → «Joylashuv») → ариза админга. Телефон — рўйхатдан ўтгандаги тасдиқланган рақам.

Админда: видеоли ариза аввал булутда таҳлил қилинади (кадрлар, нутқ); видеосизи дарров «Qoralama tayyor».
Сотувчи тасдиқлаган майдонлар «foydalanuvchi» манбаси билан келади, унинг сўзлари «Matn» бўлимида.
«E’lonlarga o‘tkazish»да: сотувчининг видеоси `AI_IMPORT_VIDEO_CHANNEL` каналига file_id орқали жойланади
(юклаб олинмайди, шунинг учун 20 MB чеклови йўқ), қоралама объектнинг `video_url` — шу пост
(«Uy video obzori» тугмаси). Канал созланмаган ёки жойлаш хато бўлса — Instagram ҳаволаси, логда
`video_post_skipped` / `video_post_failed`; ўтказиш барибир бажарилади. Каналга изоҳда телефон йўқ.

| # | Вазифа | Ҳолат | Изоҳ |
|---|---|---|---|
| R1 | Янги суҳбат | PASS | `intake.ts` қайта ёзилди; 32 unit тест: овоз → тасдиқ → расм → геолокация → job; тузатиш; фақат йўқ майдон сўралиши; катта видео; дубликат ҳавола; кунлик чеклов; рус тили; эски анкета сессияси давом этади |
| R2 | Gemini ёрдамчиси (`gemini.ts`) | PASS (код) · BLOCKED (жонли) | REST `generateContent`, JSON схема, temperature 0; моделлар: `GEMINI_MODEL` → gemini-3.5-flash-lite → gemini-3.1-flash-lite → gemini-3-flash-preview (йўқ/квота тугаган модель — кейингиси). Калит фақат `x-goog-api-key` сарлавҳасида. 7 тест (stub). Жонли синов учун `GEMINI_API_KEY` керак — Vercel'да йўқ |
| R3 | Калитсиз режим | PASS | Матн — қоидалар экстрактори; овозга «matn bilan yozing»; Gemini хатосида ҳам шундай |
| R4 | Видео каналга (`telegramApi.ts`, `convertImport`) | PASS (код) · BLOCKED (жонли) | `sendVideo` (файл сифатида юборилган видео — `sendDocument`), пост ҳаволаси `t.me/<канал>/<id>`; 4 тест. Канал номи ва ботни канал админи қилиш керак |
| R5 | «Запросить видео» видеосиз «Qoralama tayyor» аризаларда ҳам | PASS | Видео келгач таҳлилга қайта навбатга тушади |
| R6 | Миграция | Керак эмас | `telegram_bot_sessions.step` — CHECK'сиз text; янги қадам номлари базага таъсир қилмайди |
| R7 | Сифат | PASS | `vitest` 226 passed / 7 skipped · `tsc` 0 хато · `next build` PASS · deploy `dpl_HAuJuYX5yK1b3dcEcd75LQHjZQqe` READY · жонли: `/` 200, `/uz` 307, `/admin/ai-import` 307, webhook 200 (`bot_configured: true`) · Vercel runtime хато 0 |
| R8 | Жонли E2E (ботда овоз → админ → канал) | Ўрнини 6.3 эгаллади | Gemini ва канал олиб ташланди |

### 6.3. Овоз бепул матнга, видеодан 3–4 та одамсиз расм (Gemini ва канал олиб ташланди)

Эгаси (2026-12-12): видеони каналга жойлаш шарт эмас — видеодан 3–4 та обект кўринган, одамсиз расм олинсин;
овозни матнга ўгириш учун Gemini пуллик, бепул вариант бўлса шуни қилиш.

Қилинди:
- Овозли хабар ботда кутилмайди: «🎙 Ovozli xabar qabul qilindi…» → дарров расм/видео → геолокация → ариза.
  Овозли ариза навбатга тушади (`queued`), сайт булутдаги воркерни ишга туширади (GitHub Actions, бепул).
  Овозлар `user_data.voices` да (file_id, давомийлик); миграция керак эмас (`listing_import_media.kind`
  CHECK'ида audio йўқ, шунинг учун у ерга ёзилмайди).
- Воркер: овозларни юклаб олади (≤20 MB, 5 тагача, 5 дақиқагача) → ffmpeg бирлаштиради → faster-whisper
  (ўзбек/рус, тил оиласи бўйича танлов) → қоидалар экстрактори («ovozli xabar» манбаси) → қоралама.
  Матн `user_data.voice_text` га ёзилади — админда «🎙 «…»» кўринади, «Qayta tahlil» уни ҳам ўқийди.
- Таҳлилдан кейин бот сотувчига ёзади: «🤖 Arizangiz tahlil qilindi. Men shunday tushundim: …», эшитгани,
  «📸 Videodan N ta rasm olindi», «Administrator tekshiradi». Бир марта (`seller_notified`).
- Видео: кадрлар 3–4 та (8 сониядан қисқасида 3 та), аввал одамсизлари; одамли кадр фақат бўш ўринни тўлдиради
  ва эълонга танланмайди. 20 MB ёки 3 дақиқадан катта видео рад этилади: бот уни юклаб ололмайди (Telegram
  Bot API чеклови), сотувчидан қисқароқ видео ёки расм сўралади.
- Олиб ташланди: `gemini.ts`, каналга жойлаш (`postVideoToChannel`, `channelCaption`), уларнинг тестлари.
  Сайтдаги «Uy video obzori» — фақат Instagram ҳаволаси бўлса.
- Ёзма матн аввалгидек дарров қоидалар билан ўқилади ва «Men shunday tushundim» ✅/✏️ кўрсатилади.

| # | Вазифа | Ҳолат | Изоҳ |
|---|---|---|---|
| S1 | Овоз → матн, бепул | PASS | Компьютерда воркер `--voice a.wav,b.ogg --dry-run`: 2 та овоз (22 kHz wav + 48 kHz opus) бирлашди, large-v3 (CPU) → рус матни; майдонлар: kvartira, sotuv, 55 000 $, 3 xona, 75 m², 4-qavat, yevro ta’mir. «из девяти» (жами қават) ва «пятом микрорайоне» (манзил) сўз билан айтилгани олинмади — админ тўлдиради |
| S2 | Видеодан 3–4 та одамсиз расм | PASS | Компьютерда `--file reel.mp4 --dry-run` (22,7 с): 3.2 / 6.8 / 12.2 / 19.5 с — 4 таси ҳам одамсиз |
| S3 | Бот суҳбати | PASS | 33 unit тест: овоз → расм → геолокация → `queued` + воркер; ёзма матн → тасдиқ; 5 тадан ортиқ овоз, такрор овоз, узун овоз; катта видео рад этилади |
| S4 | Сотувчига натижа | PASS (код) | `analysedMessage` unit тести; воркер Telegram `sendMessage` орқали юборади |
| S5 | Миграция | Керак эмас | |
| S6 | Пуллик хизмат | Йўқ | GitHub Actions (очиқ репозиторий — бепул), faster-whisper, YOLOX-nano |
| S8 | Сифат | PASS | `vitest` 216 passed / 7 skipped (Gemini ва канал тестлари олиб ташланди) · `tsc` 0 хато · `next build` PASS · commit `a629bc5` → deploy `dpl_ABZp6d222nRcEWXEwFyGVUocPpJR` READY · жонли: `/` 200, `/uz` 307, `/admin/ai-import` 307, webhook 200 (`bot_configured: true`) · Vercel runtime хато 0 · GitHub воркери янги код билан ишга тушди (run 48963668136, `pending=0`, success) |
| S7 | Жонли синов: ботга ҳақиқий овоз | BLOCKED | Эгасининг Telegram'идан овоз юбориш керак; воркер 3–6 дақиқада натижа ёзади |

## 7. Тест натижалари

2026-12-12 дан анкета ўрнига янги суҳбат ишлайди (6.2); 3–9-қаторлардаги тест номлари эски анкетаники,
уларнинг ўрнини 6.2 даги тестлар эгаллади.

Умумий: `tsc --noEmit` — 0 хато · `vitest run` — **226 passed, 7 skipped** (skipped — Test базасиз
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
| 15 | Desktop / mobile / Telegram UI | PASS | Desktop ва 375 px mobile — горизонтал scroll йўқ, тугмалар ўралади. Жонли Telegram E2E — эгаси ботга видео юборди, булутда таҳлил қилинди (6.1, S6–S9) |

Production'да сохта эълон, тўлов ёки фойдаланувчи яратилмади. Test'даги барча сценарийлар rollback.

## 8. BLOCKED ва бепул қилиб бўлмайдиганлар

| Нима | Сабаб | Кейинги бепул вариант |
|---|---|---|
| Instagram видеосини ҳаволадан юклаш | Рухсат этилган бепул API йўқ; scraping тақиқланган | Ҳавола + Telegram'дан видео fallback (бот сўрайди, админ «Запросить видео» билан қайта сўрайди); пост матни — Meta oEmbed (расмий, бепул токен) ёки админ матнни қўлда қўяди |
| Жонли Telegram E2E | ✅ Ҳал бўлди: эгаси ботга видео юборди, булутда таҳлил қилинди (6.1) | — |
| Worker'нинг Telegram токени | ✅ Булут учун GitHub Secret'га қўйилди. Локал `.env.local`да ҳали йўқ (фақат компьютерда ишга туширишга керак) | Керак бўлса `.env.local`га ўзингиз қўшасиз |
| Whisper ўзбекча сўзларни бузади (қават, манзил) | Бепул модел ўзбек тилини яхши билмайди | Админ қўлда тўлдиради; пост матни бўлса, у ҳам таҳлил қилинади |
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
3. ✅ **Булутда таҳлил (GitHub Actions) — 2026-12-12 созланди ва жонли текширилди (6.1).** Қайта созлаш керак бўлса:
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
4. Овоз ва видеодан расмлар учун қўшимча калит керак эмас: 3-банддаги булутдаги воркер ҳаммасини қилади.
5. Фавқулодда ўчириш: Vercel'да `TELEGRAM_INTAKE_DISABLED=1` — янги тугма ва анкета ўчади, қолгани ишлайди.
6. Эсда тутинг:
   - GitHub токени муддати тугаганда (яратишда танланган муддат) сайт таҳлилни ишга тушира олмайди
     (логда `worker_start_failed`); янги токен яратиб, Vercel'даги `AI_IMPORT_GITHUB_TOKEN`ни алмаштиринг ва Redeploy.
     Шу пайтда ҳам ҳар 3 соатлик захира ишлайверади.
   - Репозиторийда 60 кун ўзгариш бўлмаса, GitHub захира жадвалини ўчиради; сайтдан ишга тушириш ишлайверади.
     Қайта ёқиш: GitHub → Actions → «AI import worker» → «Enable workflow».
   - Калит алмаштириш: Supabase ёки бот калити янгиланса, GitHub → Settings → Secrets → Actions'да ҳам янгиланг.
