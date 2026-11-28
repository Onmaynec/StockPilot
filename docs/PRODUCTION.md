# Установка StockPilot 1.0.0 и переход в эксплуатацию

## Требования

Linux (рекомендуется для сервера) либо Windows 10/11 с Docker Desktop в режиме Linux containers, Git и Docker Compose v2.24.4+. Для production подготовьте отдельное DNS-имя, TLS-сертификат с полной цепочкой и закрытый ключ. Используйте официальный CA для реального сервера. Самоподписанный сертификат применяется исключительно в CI.

## Чистая установка

1. Клонируйте проверенную версию репозитория. Скопируйте `.env.example` как `.env`: Linux — `cp .env.example .env`, PowerShell — `Copy-Item .env.example .env`.
2. Задайте три независимых сгенерированных секрета: `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `JWT_SECRET`. Например, на Linux `openssl rand -hex 32`, для JWT `openssl rand -hex 48`; на Windows можно выполнить `docker run --rm alpine:3.22 sh -c "head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'"`. Не отправляйте полученные значения в Git или чат. В `DATABASE_URL` должен быть пароль прикладной роли (URI percent-encoding для специальных символов).
3. `STOCKPILOT_ENV=production`, `DEMO_PASSWORD=`, `CORS_ORIGINS=https://wms.example.org`, `STOCKPILOT_TLS_HOST=wms.example.org`, `STOCKPILOT_TLS_DIR=/path/to/private/certs` (Windows: абсолютный путь, доступный Docker Desktop, например `C:/stockpilot/tls`). В этой директории должны быть `fullchain.pem` и `privkey.pem`. Ограничьте права на секреты, на Windows — ACL NTFS.
4. Если подсети пересекаются с локальной сетью/VPN, измените `STOCKPILOT_SUBNET`, `STOCKPILOT_DYNAMIC_RANGE`, `STOCKPILOT_PROXY_IP` и соответствующий точный `TRUSTED_PROXY_CIDRS`. Статический адрес nginx должен быть внутри подсети, но вне динамического диапазона. Для восстановления используйте отдельную свободную подсеть. Не доверяйте адресам всей Docker-сети в production.
5. Выполните:

```sh
docker compose -f compose.yml -f compose.production.yml config -q
docker compose -f compose.yml -f compose.production.yml up -d --build --wait
docker compose -f compose.yml -f compose.production.yml exec -T api python -m app.security_check
```

HTTP перенаправляется на HTTPS, nginx перезаписывает входящие заголовки IP своим TCP-адресом клиента. Не публикуйте порты API, PostgreSQL, worker и метрик. Не помещайте приложение за вторым reverse proxy без явной отдельной настройки проверки клиентского IP. По умолчанию development-конфигурация слушает только localhost; для изолированного теста в локальной сети можно явно задать STOCKPILOT_BIND в .env (камера требует HTTPS).

6. Создайте первого администратора (пароль запрашивается интерактивно; не передаётся аргументом командной строки). Эта команда работает и в PowerShell:

```sh
docker compose -f compose.yml -f compose.production.yml exec -e STOCKPILOT_BOOTSTRAP_ADMIN_EMAIL=admin@example.org -e STOCKPILOT_BOOTSTRAP_ADMIN_NAME=Administrator api python -m app.bootstrap_admin
```

Повторное создание запрещено транзакционной блокировкой. Для автоматизированного режима используйте `--password-stdin` и защищённый ввод секрета. Demo seed запрещён. Не переносите демо-базу с известными паролями в открытый интернет.

## Обновление с v0.9.0

- Сохраните существующий .env, имя Compose-проекта и PostgreSQL volume; не копируйте пример поверх рабочих секретов.
- Сделайте согласованную резервную копию с SHA-256; проверьте восстановление на отдельной площадке. Сохраните старую версию приложения и конфигурацию.
- Остановите запись, остановите API, web и worker. Выполните `docker compose down` **без -v** для пересоздания сети; не удаляйте PGDATA.
- Получите новую версию. Дополните .env параметрами из примера, пересмотрите TLS, доверенный IP и DB-пароли. Не меняйте пароль PostgreSQL только редактированием .env — на существующем volume его нужно изменить у роли в самой БД. Если секрет JWT изменён, потребуется повторный вход.
- Запустите новую конфигурацию, проверьте health/ready, app.security_check, доступность документов, остатки и журнал. Снимите контрольные отпечатки до/после (без активной записи). Если проверка не проходит, остановите трафик и восстановите старое приложение из проверенной копии на отдельной площадке. Не выполняйте down -v на рабочем проекте.

Для опубликованных образов (после подтверждённого релиза) используйте `docker compose -f compose.yml -f compose.production.yml -f compose.images.yml pull`, затем такую же команду с `up -d --no-build --wait`. Доступ к GHCR зависит от видимости пакетов; владелец должен открыть пакеты либо предоставить read:packages. Сверяйте digest с release asset.

## Резервное копирование

Включайте профиль backup с доступом к каталогу вне Git; права владельца задаются BACKUP_UID/BACKUP_GID (на Windows проверьте ACL и возможность записи из контейнера). Задайте BACKUP_HOST_DIR, срок хранения и интервал; проверьте health контейнера. Внешнее зашифрованное хранилище и мониторинг остаются ответственностью оператора. Проверьте восстановление на репрезентативных данных по [OPERATIONS.md](OPERATIONS.md).

## Обязательная ручная приёмка

Ниже незаполненный протокол, а не свидетельство прохождения:

| Проверка | Что зафиксировать | Статус |
|---|---|---|
| AT-11 | Оборудование, размер БД, резервная копия, время с момента недоступности до возврата трафика, RTO < 30 минут, совпадение журналов/документов/остатков | Ожидает реального стенда |
| AT-12 | Физический Android/iOS, Chrome/Edge/Firefox по доступности, разрешение/отказ камеры, USB/Bluetooth-сканер, ручной ввод, потеря сети, отбор→отгрузка→сверка | Ожидает физического устройства |
| Безопасность | Независимая проверка TLS, RBAC, секретов, журналов, доступа к БД и инфраструктуры, отсутствие Blocker/Critical | Ожидает аудит |
| AT-10 | Приложить успешный CI и отдельно длительный production-профиль, если требуется SLA | CI подтверждает только тестовую среду |

Автоматизированные проверки не заменяют эти протоколы. После завершения CI и ручной приёмки запускается workflow «Выпуск StockPilot 1.0.0» из main с ссылкой на протокол и подтверждением. Стабильный тег/релиз не создаётся без этих условий.


CI публикует только образы кандидата `sha-<commit>` после прохождения всех автоматических проверок ветки release/1.0.0. Для испытания укажите `STOCKPILOT_IMAGE_TAG=sha-<commit>` в .env, если пакеты доступны. Тег `1.0.0` и стабильный GitHub Release формируются отдельным workflow после ручной приёмки. Проверка Gitleaks охватывает историю и снимок исходников; четыре точечных исключения в .gitleaksignore относятся к историческим тестовым Idempotency-Key, исходные строки проверены, текущие тесты используют случайные UUID.


Если GHCR отклоняет push с `denied`, проверьте доступ GitHub Actions к пакетам владельца и связь пакетов с данным репозиторием. Если требуется, владелец может сохранить отдельный токен с `write:packages` в Actions secret `STOCKPILOT_PACKAGE_TOKEN`; не вставляйте его в репозиторий. Workflow использует этот секрет только для входа в GHCR; без него — штатный GITHUB_TOKEN. Архив образов кандидата и SHA-256 загружаются в CI до попытки push. Архив позволяет провести приёмку даже при отказе GHCR:

```sh
sha256sum -c stockpilot-candidate-images.tar.gz.sha256
docker load -i stockpilot-candidate-images.tar.gz
```

На Windows для сверки воспользуйтесь `Get-FileHash stockpilot-candidate-images.tar.gz -Algorithm SHA256` и сравните с sidecar. Задайте `STOCKPILOT_IMAGE_TAG=sha-<commit>` из конкретного CI, запустите Compose с compose.images.yml, `--no-build --pull never`. Архив включает только собственные образы API/worker и web; образ PostgreSQL потребуется отдельно. Это кандидат, а не стабильный релиз.
