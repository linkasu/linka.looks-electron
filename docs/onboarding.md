# Устройство проекта и сценарии разработчика

LINKa. смотри — настольное приложение для общения карточками и набора текста.
Начинайте с границ процессов, затем найдите страницу и проследите её действие
до хранилища. Ниже описан текущий код, а не будущие account-контракты.

## Стек и границы

- **Renderer** — [src/frontend](../src/frontend): Vue 3, TypeScript, Vuetify 3,
  Vue Router и Pinia. Vue связывает реактивное состояние с компонентами страниц;
  Composition API (`ref`, `computed`, `watch`) используется в интерфейсе,
  Vuetify даёт общие формы, диалоги и оформление. Это практическое объяснение
  роли текущего стека, не утверждение об исторических мотивах его выбора.
- **Main** — [src/electron](../src/electron): окна, lifecycle, локальная библиотека,
  файловые диалоги, интеграции оборудования, обновления и отправка телеметрии.
  Это локальная часть приложения на TypeScript/Node.js, а не удалённый сервер.
- **Common** — [src/common](../src/common): общие типы, формат набора, константы
  и утилиты. Например, `ConfigFile` описывает данные, а `ICloudStorage` —
  общий интерфейс renderer-клиента и main-реализации.
- **C#** — headless Tobii backend для Bubble, не весь локальный backend.
  Overlay и tray остаются Electron; отдельный агент запускается тем же executable.
  Подробнее: [архитектура Bubble](bubble-architecture.md).

В [main.ts](../src/electron/main.ts) профиль выбирается **до** импорта прикладных
модулей, затем обычный запуск передаётся в
[looksMain.ts](../src/electron/looksMain.ts).
[Вход renderer](../src/frontend/main.ts) получает профиль через
`app:runtimeProfile`; [bootstrap](../src/frontend/bootstrap.ts) создаёт Pinia,
загружает настройки, подключает PageWatcher, router и Vuetify, монтирует App.
[App.vue](../src/frontend/App.vue) выбирает основной интерфейс или legacy-форму
активации и показывает именованные router views страницы и панели.

Общая [карта каталогов](../agents/structure.md) полезна для навигации, но её
упоминание Vuex устарело: текущее хранилище — Pinia.

## Состояние, настройки и IPC

[useLooksStore](../src/frontend/store/index.ts) содержит настройки, состояние
редактора и просмотра. Компоненты вызывают actions: например, `updateButton`,
`createSet`, `loadEditor`, `loadExplorer`, `saveEditor`, `saveEditorAs`.
[settingsPersistence.ts](../src/frontend/store/settingsPersistence.ts) сначала
синхронно читает snapshot через `electron-store`, включая совместимое чтение
старого `voice`, и лишь затем инициализация записывает настройки. Начальные
параметры ввода отправляются явно после hydration. Временное состояние редактора
и паузы не следует смешивать с persisted settings.

Файловый путь действия:

```text
страница → Pinia action → frontend storageService
        → именованный storage:* IPC → CardsStorage в main → .linka / media
```

[Клиент storage](../src/frontend/services/card-storage-service.ts) вызывает
`ipcRenderer.invoke`. [Main storage](../src/electron/services/card-storage-service.ts)
регистрирует `storage:*` по явному списку
[ICloudStorage.getMethods()](../src/common/abstract.ts), например
`storage:getConfigFile`, `storage:copyToTemp`, `storage:defaultToTemp`,
`storage:saveSet`. Это не универсальный вызов произвольного метода.
Обычные операции ограничены библиотекой и зарегистрированными временными файлами;
внешний архив входит через отдельный импорт.

Библиотека локальная и общая для установки, не облачное хранилище по email.
По умолчанию это `Documents/LINKa` в домашнем каталоге
([выбор пути](../src/common/libraryPath.ts)). Активация не переносит файлы
между аккаунтами; готового сценария смены email/logout в текущем клиенте нет.

## Страницы

Полный список из [router/index.ts](../src/frontend/router/index.ts).
Используется hash-навигация; `:path` — параметр пути, разделители библиотеки
кодируются символом `§`, а не произвольный URL к серверу.

| Маршрут              | Страница и назначение                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `/authors`           | AuthorsView: авторы и участники.                                                                   |
| `/eye-typing`        | EyeTypingView: набор текста для общения.                                                           |
| `/`                  | Redirect на `/§`, корень локальной библиотеки.                                                     |
| `/settings`          | SettingsView: настройки приложения и ввода, consent, Bubble.                                       |
| `/calibration`       | CalibrationView: согласование масштаба экрана и проверочные мишени; не калибровка Tobii.           |
| `/tobii-calibration` | TobiiCalibrationView: запуск калибровки Tobii или применение сохранённой при доступном устройстве. |
| `/set/:path`         | SetExplorerView: использование набора, страницы карточек, викторина и соотнесение.                 |
| `/edit/:path`        | EditorView: создание и редактирование набора; режим помощника.                                     |
| `/:path`             | HomeView: папки и наборы локальной библиотеки.                                                     |

Настройки, редактор и авторы помечены режимом `assistant`; остальные маршруты —
`gaze`. Это метаданные взаимодействия, не права доступа. RegisterForm не отдельный
маршрут: её показывает App, когда `pcHash === "unknow"`.

## Создать → изменить → сохранить → использовать

1. В HomeView нажмите **«Создать набор»**: переход в `/edit/:path` с окончанием
   `§new` открывает ввод имени. `createSet` создаёт временный архив через
   `storage:defaultToTemp`. Для существующего набора `loadEditor` сначала делает
   `storage:copyToTemp`: редактирование медиа не должно портить исходник.
2. В EditorView настройте страницы и карточки: текст, изображение, озвучку;
   режим страницы — `standard`, `quiz` или `match`. Локальные файлы можно выбрать
   диалогом; поиск картинок и синтез новой речи требуют соответствующих сервисов.
3. **Сохранить** вызывает `saveEditor` → `storage:saveSet` со snapshot конфигурации.
   Main собирает и проверяет новый ZIP во временном соседнем файле и затем
   подменяет целевой архив. Поздние изменения не становятся сохранёнными только
   потому, что завершилась более ранняя операция.
4. **Сохранить как** вызывает `saveEditorAs`: другое имя, `createOnly=true`,
   без перезаписи существующей цели. При ошибке сохранения интерфейс сообщает
   о ней; не считайте копию созданной до успешного ответа. Если за время записи
   появились изменения, редактор остаётся с несохранённым состоянием; иначе
   открывается `/set/:path` новой копии.
5. Откройте набор из библиотеки в SetExplorerView и используйте карточки.
   Редактор и просмотр разделяют revision-owner загрузки: устаревший ответ
   не должен заменять уже выбранный набор. Удаление набора доступно через
   инструменты просмотра и корзину, не через кнопку удаления набора в редакторе.

`.linka` — ZIP с `config.json` и файлами изображений/звука, на которые ссылаются
карточки. Текущий формат страниц — `3.0`, старый `2.0` читается с миграцией.
Поля, режимы, размеры и совместимость описаны в
[документе формата](linka-format-ru.md); не создавайте параллельную спецификацию.

## Сеть, активация и consent — разные вещи

- **TTS**: [TTSServer](../src/frontend/utils/TTSServer.ts) запрашивает синтез речи;
  при включённом installation-token пути используется `tts:anonymous` в main.
  [TTS](../src/frontend/utils/TTS.ts) воспроизводит сохранённое аудио карточек
  из архива, а произвольный текст озвучивает через сервис. Новую сетевую озвучку
  нельзя обещать offline; уже вложенное аудио не требует повторного синтеза.
- **Pictures**: банк изображений нужен для поиска и скачивания новых картинок.
  Уже вложенные изображения и локальное редактирование не зависят от банка.
- **Legacy activation**: [ActivationService](../src/frontend/services/ActivationService.ts)
  использует `requestActivation`/`activate`, сохраняется `pcHash`.
  [RegisterForm](../src/frontend/views/RegisterForm.vue) обслуживает именно этот
  текущий путь. Это не новый verified-email account, не telemetry consent
  и не offline receipt.
- **Identity и Metrics**: текущий
  [телеметрический клиент](../src/electron/telemetry/index.ts) получает отдельную
  installation identity через Identity и отправляет Metrics schema 2 в `/v2/batches`.
  Имя локального каталога `telemetry-v3` не доказывает реализованный account-aware V3.
  Durable account-aware V3, новый verified-email/logout и capability-based startup
  остаются не реализованы в клиенте; задачи #34/#175 заблокированы.

[TelemetryController](../src/electron/telemetry/controller.ts) сохраняет независимый
выбор: `unknown` не создаёт sender, `enabled` разрешает запись событий,
`disabled` сохраняет отказ, отключает sender и вызывает очистку его identity.
Это не обещание успешного server revoke при недоступной сети. Регистрация
и consent не должны подменять друг друга.

После существующей активации локальная библиотека, редактор и сохранённые медиа
не требуют постоянной сети. Однако текущая новая установка всё ещё показывает
legacy-форму без `pcHash`: согласованная будущая политика «offline всем» ещё
не реализованный startup FSM. Не описывайте её как доставленную возможность.

## Подготовка и безопасный запуск

Базовый toolchain: **Node 22.22.2, npm 10.9.7**. Установка — `npm ci`.
Это не только распаковка JavaScript: `postinstall` выполняет pinned EyeLog
provisioning и `electron-builder install-app-deps`; нужны сеть и подходящая среда
для нативных зависимостей. Не обходите ошибку provisioning ради продолжения сборки.

`npm run electron:build` запускает предварительное staging approved predictor,
подготовку EyeLog, C# backend и runtime prerequisites; чистого checkout самого
по себе недостаточно. Порядок проверок, approvals и разделение build/qualification/
publication смотрите в [CI pipeline](ci-pipeline.md) и
[CI operations](ci-operations.md). Успешная сборка не разрешает выпуск.

**Осторожно: `npm run serve` и `npm run electron:serve` — оба alias для `vite`.**
[vite.config.ts](../vite.config.ts) автоматически запускает Electron; это не
renderer-only команды. Запускайте видимый GUI в hosted CI/на готовом стенде
или после явного согласия на локальный desktop.

`electron:serve` автоматически использует отдельные development userData и
`Documents/LINKa Development`, synthetic identity, без реальных Identity/Metrics
запросов; production-профиль и наборы не копируются. Это не полностью сетевой
sandbox: TTS и pictures остаются отдельными интеграциями. Packaged binary не получает
development bypass через `NODE_ENV` или аргументы. `IS_TEST=1` отключает autostart
в Vite и использует отдельный тестовый контракт с подготовленными путями;
не применяйте его как способ работы с production-настройками.

Локально допустимы unit и browser-only headless проверки, например
`npm run test:unit`. Имена прочих проверок: `npm run typecheck`, `npm run lint`,
`npm run format:check`; используйте hosted CI, а не неограниченный тяжёлый запуск
на рабочем Mac. Electron suite — только с разрешённым GUI; существующий guard:

```sh
E2E_ALLOW_VISIBLE_DESKTOP=1 npm run test:e2e
```

Это **явный opt-in**, не команда обычной headless-проверки; нужны зависимости
и ресурсы сборки. PowerShell-вариант и browser-only команды приведены
в [README](../README.md). Один `CI=true` не разрешает видимые Electron-тесты.
`npm run prototype:keyboard` — отдельное браузерное typing demo, не готовый
веб-редактор наборов: веб-редактор отложен.

В публичные примеры и отчёты не включайте production `endpoint.json`, email,
коды, токены и частные профили. Наличие SDK, DLL, installer-конфига или теста
не доказывает hardware/installer/release PASS: Tobii, физический контроллер
и реальные установочные сценарии требуют своих результатов.
