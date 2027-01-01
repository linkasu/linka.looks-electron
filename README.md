# linka.looks-electron

[Устройство проекта и сценарии разработчика](docs/onboarding.md)

<details>
<summary>Локальная работа с проектом</summary>

## Project setup

Используйте Node **22.22.2** и npm **10.9.7**. `npm ci` выполняет provisioning
EyeLog и подготовку нативных зависимостей; нужны сеть и подходящая среда.
Сборка installer дополнительно требует approved predictor/runtime inputs.
Порядок подготовки и approvals: [CI operations](docs/ci-operations.md)
и [CI pipeline](docs/ci-pipeline.md).

```
npm ci
```

### Development server start

Команда открывает Electron в отдельном development-профиле; запускайте её только
при согласии на видимое окно. `npm run serve` — тот же Vite alias, не renderer-only
сервер.

```
npm run electron:serve
```

### Compiles and minifies for production

```
npm run electron:build
```

### Run your unit tests

```
npm run test:unit
```

### Тесты без неожиданных окон Electron

Unit-тесты и browser-only headless suites можно запускать локально без разрешения
на видимые окна:

```sh
node --test scripts/ci/electron-test-permission.test.cjs
npx playwright test --config=playwright.keyboard-prototype.config.ts
npx playwright test --config=playwright.caret.config.ts
```

Полный Electron suite запускается в GitHub Actions или на выделенном стенде
с проверенной готовностью desktop. Намеренный локальный интерактивный запуск:

```sh
E2E_ALLOW_VISIBLE_DESKTOP=1 npm run test:e2e
E2E_ALLOW_VISIBLE_DESKTOP=1 npx playwright test --config=playwright.typing.config.ts
E2E_ALLOW_VISIBLE_DESKTOP=1 npx playwright test --config=playwright.packaged.config.ts
```

Команды typing/packaged требуют заранее подготовленной сборки и ресурсов.
В PowerShell opt-in задаётся как `$env:E2E_ALLOW_VISIBLE_DESKTOP="1"` перед командой;
после запуска удалите его: `Remove-Item Env:E2E_ALLOW_VISIBLE_DESKTOP`.
Без `GITHUB_ACTIONS=true` или точного opt-in `E2E_ALLOW_VISIBLE_DESKTOP=1`
Electron-тесты завершаются с `VISIBLE_ELECTRON_REQUIRES_OPT_IN` до build,
webServer и Electron. Прямой запуск Electron-конфигов Playwright тоже проверяет
разрешение; один `CI=true` его не даёт. Это UX guard от случайных окон,
а не граница аутентификации. Полный GUI gate и его CI screenshots/reports сохранены.

### Customize configuration

Build configuration lives in `vite.config.ts` and `package.json`.

</details>

## CI и выпуск

- [Устройство pipeline и контракты кандидата/квалификации](docs/ci-pipeline.md).
- [Операции: PR, candidate, диагностика, publication и mirror](docs/ci-operations.md).
- [Проверки миграции и реальные canary runs](docs/ci-migration-verification.md).

Релизный installer собирается один раз. Qualification и publication используют те
же hash-bound bytes; diagnostic и cancelled результаты не разрешают публикацию.
Модельные вычисления выполняются отдельно на Book, не при обычном app PR.

## Техническая статистика

Приложение не отправляет технические события, пока пользователь явно не разрешит это в первом уведомлении. Уведомление можно отложить без ограничения основной или offline-работы; состояние останется неопределённым и события отправляться не будут. Выбор сохраняется на устройстве и изменяется в настройках.

События содержат только идентификатор активированной установки, название действия и версию приложения. Содержимое карточек, названия файлов, пути и тексты ошибок не отправляются. Активация и работа без интернета не зависят от этого выбора.

---

<details>
<summary>Как оформить багрепорт</summary>

- заходите в issues https://github.com/linkasu/linka.looks-electron/issues
- нажимаете на кнопку `new issue`
- описываете проблему по шаблону:

```
Проблема возникла на странице
...

Ожидаемое поведение
...

Реальное поведение
...
```

- после того, как issue создан, добавляете к нему label `bug`

</details>

## Лицензия

Собственный программный код LINKa в этом репозитории распространяется на условиях
GNU General Public License версии 3 или, по выбору получателя, любой более поздней
версии (SPDX: `GPL-3.0-or-later`). Полный неизменённый текст GPLv3: [LICENSE](LICENSE).

Разрешены использование, форки, изменения и коммерческое использование. При
распространении покрываемого GPL кода и производных программ необходимо соблюдать
GPL: сохранять уведомления об авторстве, лицензии и отсутствии гарантий, отмечать
изменения и их даты, предоставлять соответствующий исходный код получателям и
лицензировать покрываемую производную программу на условиях GPL. Личные изменения,
которые не распространяются, публиковать не требуется. Гарантии не предоставляются
в пределах разделов 15–16 GPLv3.

Авторы и правообладатели сохраняют права на свои вклады; существующие имена и годы
авторства сохраняются в исходниках, уведомлениях и истории Git. Поддержка или участие
АНО «Линка» сами по себе не означают передачу ей исключительных прав. Copyright FSF
в тексте GPL относится к тексту лицензии, а не к авторству программы. Ранее
предоставленные права на версии под MIT/BSD/ISC не отзываются.

Эта GPL-декларация относится только к собственному программному коду и не
перелицензирует сторонний код, SDK/DLL Tobii, Unity-компоненты, зависимости,
изображения, звуки, шрифты, бренды и учебные материалы. Их исходные лицензии,
атрибуция и ограничения сохраняются; права на товарные знаки не предоставляются.
Публичная доступность файла не заменяет разрешение правообладателя. Совместимость
всей готовой сборки с GPL и права на материалы без подтверждённой лицензии этим
изменением не устанавливаются.

Конкретные исключения и сохранённые уведомления: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
