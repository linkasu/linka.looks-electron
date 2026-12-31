# Identity account I1: контракт Looks

Статус: source contract и синтетическая interoperability-проверка, **не разрешение на
production/client rollout**. Account FSM/UI/IPC/secure storage и V3 sender этим
изменением не добавляются. Обязательный server-first milestone для #34/#175 остаётся.

## Зафиксированные источники

- Identity contract/capability source: `bfc4587c0ed8caf8172f15b369df1afa21e1cb90`.
- Identity canonical-vector qualified main: `08eec153bd64f74ba2f9c8af97b74385aded0be5`.
- OpenAPI blob: `17a1eb0bf998d379a8ca6527fef80e3dcfb61b50`
  (`openapi/openapi.yaml` на указанном Identity source; wire I1 `contract_version: 1`,
  не произвольное повышение общей версии OpenAPI).
- Canonical corpus:
  `internal/token/testdata/registration_receipt_v1.json`,
  Git blob `a5427718faa1e88d71397d3fbc3627244798fb39`, SHA256
  `bb626ba6d3b8de57e5b4a55e4ac710cd73e4315665b61537cf3e77f5b8c1c0c3`.
  `src/electron/tests/fixtures/account-contract.json` — побайтовая копия.
- Формат/семантика: Identity `internal/accountbroker/types.go`,
  `internal/installationbroker/broker.go`, `internal/httpapi/public_account_handlers.go`,
  `internal/token/{registration_receipt,codec}.go`,
  `docs/{public-product-accounts,adr/0001-offline-registration-receipt}.md`.

Наблюдавшаяся trusted target configuration: issuer
`https://api.identity.linka.su`, product `linka-looks`, account policy
`product-registration-v1`, installation policy `2026-07-19-v3`. Это не issuer,
угаданный из URL. Public JWKS path — `/.well-known/jwks.json`; наблюдался HTTP
max-age300. Для ранее наблюдавшейся revision
`bba38sb81lakr8ef6159` существующие CI records связывают source348d94be с
GHCR build digest `ceb95e45…`, затем mirrored/deployed digest `0d4878a7…`:
publish42620469188/job129171027640 и deploy42621149593/job129173357489.
Это CI-record evidence, не проверенная supply-chain attestation/registry contents
или свежий runtime probe. Operational OTP/target capability не квалифицированы;
после source merge production не обновлялся этим изменением.

## Credentials и wire

Native main-process transport не отправляет Origin и не получает workload secrets.
Для browser-клиента действует только точный server allowlist, не `*`.
Account routes требуют один Authorization, `application/json`, non-null object
до4KiB, без query и неизвестных полей; JSON replies — `Cache-Control: no-store`.

- POST `/v1/public/installations`: без credential; request
  `request_id,product_id,platform,preference,policy_version,recorded_at`;
  успех201 installation DTO.
- POST `/v1/public/email/challenges`: installation refresh JWT; request
  `request_id,product_id,email,purpose,client_nonce,holder_role`; успех202 challenge DTO.
- POST `/v1/public/email/challenges/{id}/verify`: тот же installation refresh JWT;
  request `product_id,code,client_nonce`; успех200 registration DTO.
- POST `/v1/public/account-sessions/refresh`: opaque account refresh capability;
  request `{}`; успех200 registration DTO с новой capability.
- POST `/v1/public/account-sessions/revoke`: account access JWT; request `{}`;
  успех200 `{revoked:true}`.
- PUT `/v1/public/account-profile`: account access JWT; request
  `version,holder_role,country?,region?`; успех200 полный profile.

Bootstrap использует `preference:"unknown"`: без telemetry consent, suppression
или Metrics JWT. Это не обход deny. `request_id` — UUID; `platform` —
`windows|macos|linux|web|android|ios`. Policy обязана быть разрешённой; `recorded_at`
не старше24часов и не позже server now+5минут. Успех содержит
`installation_key,product,platform,preference,policy_version,recorded_at,refresh_token,refresh_expires_at,metrics_token`.
Для unknown `metrics_token:null`. Installation refresh — JWT, не opaque account refresh.

Begin: request UUIDv4, `purpose:"product_registration"`, nonce32случайных байта в
canonical unpadded base64url (43символа), `holder_role:"self"|"representative"`.
Ответ: `contract_version:1,challenge_id,status,expires_at,resend_after`.
Verify: `code` — строка из шести цифр; исходные product/nonce/installation binding
не меняются. Ни nonce, OTP, email, токены, ни receipt не добавляются в renderer view,
логи, telemetry или реальные committed fixtures.

Registration DTO:
`contract_version:1,product,account_key,installation_key,account_profile,account_token,refresh_token,refresh_expires_at,registration_receipt,metrics_token`.
`account_token` имеет `access_token,token_type:"Bearer",expires_at`.
Account refresh — opaque canonical base64url32байта/43символа; заменять атомарно
после rotation. Replay старой capability отзывает session family.
На pinned source Verify/Refresh возвращают `metrics_token:null`; это допустимо
и не доказывает готовность V3.

Profile:
`product,account_key,version,holder_role,country,region,updated_at`.
`version` — server uint64/CAS; JS consumer не вправе молча округлять значения вне
safe integer range. `country/region` — заявленные коды `RU`/`RU-MOW`, не IP/GPS,
диагноз или произвольный адрес; omission/пустая строка очищают их.
HTTP time.Time поля — RFC3339 строки с возможной дробной частью; receipt times ниже
отдельно являются Unix seconds.

Public account alias относится к account audience; installation alias — к
настроенному telemetry audience. Будущий Metrics account alias не выводится из
renderer/email/legacy hash и не приравнивается молча к receipt.sub.

## Очередь OTP и ошибки

- `queued` — принятое durable ожидание, не SMTP acceptance/доставка/verification.
  Queue deadline48часов от первого Begin; TTL кода10минут начинается при SMTP claim.
- Exact Begin retry — status poll с тем же request ID и полным binding: без новой
  отправки, quota charge, reset срока или места в очереди. Изменённое тело с прежним
  ID даёт409; нельзя «исправить» конфликт новым ID автоматически.
- Статусы challenge:
  `queued|pending|verified|delivery_failed|expired|locked|cancelled`.
  Delivered/uncertain отображаются как pending, не как verified.
- Anti-abuse: contact6/15минут, resend floor60секунд, максимум5 неверных OTP-попыток.
  SMTP budget по умолчанию200/rolling24h и1/секунду; configured daily limit1..10000
  также ограничивает requested/delivering queue. Full queue —429/Retry-After60,
  не успешный enqueue. Это не provider capacity approval.
- Только доказанный отрицательный SMTP4xx без acceptance откладывает тот же job
  на5минут. Network/EOF/uncertain не разрешают автоматический повтор SMTP.
  Client failure/timeout не означает, что durable Begin не состоялся.

Ошибки `{error}`:400 `invalid_request`/`challenge_rejected`,401
`invalid_credential`,403 `forbidden`/`forbidden_origin`,409 `conflict`,429
`rate_limited` с целочисленным `Retry-After` в секундах,503 `account_unavailable`.
Они не дают права стирать библиотеку, черновик, настройки или менять binding/retry IDs.
Revoke не равен account deletion и не обещает отзыв всех ранее выданных JWT.

## Read-only capability и offline policy

GET `/v1/public/registration-capability?product_id=linka-looks&policy_version=product-registration-v1`
не требует Bearer/body. Ровно по одному query key; malformed/extra/duplicate→400,
валидный disallowed product/policy→200/false. Ответ строго:
`contract_version:1,product_id,policy_version,registration_available,account_contract_version:1`;
no-store. Product — `^[a-z][a-z0-9_-]{1,63}$`; query policy — canonical trimmed
UTF-8 длиной1..100символов, без `@`/Unicode controls.

`PUBLIC_REGISTRATION_CAPABILITY_ENABLED` defaultfalse и отдельно от account broker.
Enabled checks: свежий local worker, read-only DB/schema/rolling quotas, bounded
no-send TLS/AUTH Probe и failure-generation fence; не Send/Begin/claim/quota write.
Cooperative budget2секунды, отдельный limiter1/30секунд (`Retry-After:30`),
прежний shared public limiter (`Retry-After:1`). HEAD→405 до readiness,
OPTIONS принимает query без probe. Положительного cache нет.

Missing/404/malformed/timeout/5xx/неподтверждённая capability означает unavailable.
Для Looks offline AAC разрешён всем; startup gate допустим только после
подтверждённой capability. Восстановление сети не прерывает разрешённый offline-сеанс.
Нельзя копировать старую server-doc mandatory-all-online matrix в Looks UI.
Source presence или `/readyz:200` не заменяют target qualification/доставку.

## Receipt и доверенные ключи

Compact JWS/JWT: EdDSA/Ed25519, server header строго `alg:"EdDSA",typ:"JWT",kid`;
максимум8192байт. Claims строго:
`contract_version:1,iss,sub,aud:"linka-product-registration",product,subject_type:"registration_receipt",installation_key,holder_role,policy_version,verified_at,iat,jti`.
`sub` — account alias, aliases —64lowercasehex. Roles — self/representative,
`jti` — UUID, receipt policy — canonical trimmed UTF-8 **1..100байт**, без `@`/controls.
`verified_at/iat` — int64 Unix seconds, `0<verified_at<=iat`.
Server codec отвергает неизвестные/duplicate/case-aliased поля, invalid UTF-8 и
trailing JSON. Полей exp/scope/sid/session_credential в receipt нет.

Receipt — подписанное локальное свидетельство, не online Bearer или consent.
После established verification вызывающий код сопоставляет product/installation
с доверенным main context и проверяет согласованность sub с account DTO.
Одной корректной подписи или декодированного payload недостаточно.

- Только ранее доверенный issuer/keyring; токен не задаёт JWK, jku/x5u URL или
  другой trust root. В interop tests — только `createLocalJWKSet`/`jwtVerify`.
- HTTP JWKS max-age300 — online freshness, не TTL receipt. По ADR0001 сохранять
  проверенный public key вместе с receipt в protected storage. Routine retirement
  и отсутствие старого ключа в новом JWKS не стирают уже проверенное offline evidence.
- Receipt не имеет exp; нельзя добавлять maxTokenAge/local-clock expiry из срока
  access JWT, refresh family или HTTP cache. Tests проверяют Unix1/4000000000.
- Unknown key, malformed/inconsistent receipt или protected-storage failure не
  переводят пользователя в registered и не разрешают plaintext credentials.
  Они не отключают разрешённое offline AAC. Online session/revoke/consent checks
  остаются независимыми.
- Compromise/revocation/новая policy требуют отдельного operational contract;
  этот source-only пакет не объявляет решение для всех будущих key incidents.

## Что проверяет fixture — и чего не проверяет

Публичный toy seed уже используется серверными tests; corpus имеет kid `test`,
issuer `identity.test` и fabricated a/b/c aliases, не production key/identifiers.
Go test сравнивает corpus с фактическим signer/verifier; Looks использует
независимый pinned test-only `jose@6.3.1` (MIT, dependency-free ESM).

Семь vectors: valid, wrong_issuer, wrong_audience, wrong_product,
wrong_installation, wrong_key, unknown_kid. Wrong product/install являются
корректными server receipts, но не проходят caller binding; остальные negatives
отвергаются actual verifier. Нельзя считать все negatives только signature failures.

`account-receipt-contract.spec.ts` — test-only interoperability seam, **не shipping
strict I1 parser/cache**. Он не реализует secure storage, JSON-duplicate/type/
unsafe-integer hardening для сетевого/storage input, credential lifecycle или UI.
Production TTL/key-revocation поведение, target OTP/capability, реальная доставка
и Metrics V3/every-writer/storage/privacy/rollback не квалифицированы этими tests.

Будущий logout/account switch обязан инвалидировать старые flows/credentials и
не отправлять прежнюю очередь под новым account, сохраняя общую локальную библиотеку,
медиа, черновики и настройки. Такие runtime changes ждут полного server-first
milestone; этот пакет не обходит его и не закрывает #34/#175.
