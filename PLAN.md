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
