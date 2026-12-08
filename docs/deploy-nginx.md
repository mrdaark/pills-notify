# Развёртывание за Nginx на хосте

Схема: Android → HTTPS на Nginx → `http://127.0.0.1:8080` → `app`. Сервис `worker` использует тот же том SQLite, не слушает порт и выходит в Интернет для Web Push. В Compose нет Nginx, Certbot или файлов сертификата.

Пример для Linux с Nginx и Certbot, установленными на том же хосте. Выполняй команды из корня проекта. Замени `meds.example.com` на свой домен. Если Nginx запущен в другом контейнере либо на другой машине, эту loopback-схему копировать как есть нельзя: `127.0.0.1` там указывает на другой сетевой стек. Не публикуй HTTP-бэкенд на `0.0.0.0` ради обхода этого ограничения.

## 1. Compose

```sh
umask 077
cp -n env.example .env
chmod 600 .env
```

Заполни `.env`:

- `PUBLIC_ORIGIN=https://meds.example.com` — ровно тот origin, с которого браузер откроет PWA, без пути и завершающего слеша. Не URL бэкенда: он используется для проверки `Origin` при записи.
- `APP_PORT=8080` — порт на `127.0.0.1`. Если занят, измени его и порт в `proxy_pass` в конфиге Nginx. Внутренний порт контейнера остаётся `8080`.
- `APP_TZ` — часовой пояс графика; проверь до первого запуска, потому что он закрепляется в SQLite. При смене часового пояса существующей базы нужна явная миграция.
- `APP_USER`, `APP_PASSWORD` — параметры Basic Auth. Для пароля используй случайное значение от 20 символов, например из `openssl rand -hex 24` выполненного в своём терминале.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — отдельные от HTTPS-сертификата данные Web Push. `VAPID_SUBJECT=mailto:твой-адрес`.

Вариант генерации VAPID-ключей только через Docker, без Node.js на хосте:

```sh
docker build -t pills-notify:local .
docker run --rm --network none pills-notify:local ./node_modules/.bin/web-push generate-vapid-keys
```

Сохрани приватный ключ и пароль только в приватном `.env` и защищённом бэкапе. Не отправляй вывод команды в чат. При обновлении не перегенерируй VAPID-ключи.

```sh
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
```

Оба контейнера должны быть `healthy`; проверка `worker` читает время его последнего успешного цикла из общей базы. `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/info` должен вернуть `401`: API доступен только с учётными данными. Не выполняй `docker compose down -v`, если хочешь сохранить базу.

## 2. Nginx и сертификат

Подключай файл под одним именем, например `/etc/nginx/conf.d/pills-notify.conf`; он должен подключаться внутри `http {}`. На Debian/Ubuntu также можно установить его в `sites-available` и включить через `sites-enabled`, но не дублировать в обоих каталогах. На хосте должен быть только один набор `server` блоков приложения для этого домена. Если IPv6 в системе отключён, удали строки `listen [::]`.

Если сертификат уже выпущен или им управляет твой Nginx-стек, пропусти bootstrap. Укажи реальные пути к `fullchain.pem` и `privkey.pem` в `deploy/nginx/pills-notify.conf`, затем установи итоговый vhost. Nginx завершает TLS; выпуском и продлением занимается Certbot или другой ACME-клиент, а не приложение.

### Первый выпуск через Certbot webroot

Укажи реальный домен в обоих шаблонах. Для HTTP-01 публичный DNS `A` (и `AAAA`, если задана) должен указывать на этот Nginx, а порт `80/tcp` должен быть доступен снаружи. Если входящий HTTP недоступен, используй DNS-01 у своего провайдера и готовые пути сертификата.

```sh
sudo install -d -m 0755 /var/www/letsencrypt
sudo install -m 0644 deploy/nginx/pills-notify.http.conf /etc/nginx/conf.d/pills-notify.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/letsencrypt \
  --cert-name meds.example.com -d meds.example.com
```

Bootstrap отвечает только на ACME и не проксирует приложение без TLS. После успешного выпуска **замени** временный файл итоговым:

```sh
sudo install -m 0644 deploy/nginx/pills-notify.conf /etc/nginx/conf.d/pills-notify.conf
sudo nginx -t && sudo systemctl reload nginx
```

Итоговый конфиг сохраняет доступ к HTTP-01 для продления; остальной HTTP перенаправляет на HTTPS. При `certonly` настрой перезагрузку Nginx после успешного продления, если у тебя нет такого хука:

```sh
sudo install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
sudo install -m 0755 deploy/nginx/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
sudo certbot renew --cert-name meds.example.com --dry-run
```

Убедись, что в системе включено автообновление Certbot (timer или cron, зависит от способа установки). Сертификат Certbot и ключи VAPID — независимые вещи; после обычного продления сертификата заново подписывать телефоны не нужно.

## Обновление существующего запуска

Перед обновлением сделай согласованный бэкап через команду из README. Затем пересобери и перезапусти оба контейнера (`docker compose up -d --build --wait`) и перезагрузи PWA на телефоне. Миграции сохраняют журнал; старые импортированные черновики запросят подтверждение, уже активированные курсы не меняются — их нужно сверить отдельно. Не запускай старый образ поверх обновлённой SQLite: для отката используй бэкап, сделанный до миграции. При смене тега образа на `pills-notify:local` оставайся в каталоге существующего деплоя и сохрани прежнее имя проекта Compose (`-p` / `COMPOSE_PROJECT_NAME`, если задавал). Тогда Compose подключит тот же том SQLite.

## 3. Проверка

```sh
curl -I http://meds.example.com/
curl -I https://meds.example.com/api/info
```

Ожидаемо: `308` с `Location: https://meds.example.com/`, затем `401` с `WWW-Authenticate` и `Cache-Control: no-store`. После входа в Chrome проверь список курсов и сохранение тестового черновика. Проверь [пуш на Android](push-device-check.md) до активации реальных курсов.

Nginx передаёт `Authorization` и фактический `Origin` браузера, отключает proxy cache и access log для сайта, ограничивает частоту HTTPS-запросов по IP. Лимит не заменяет VPN/allowlist, если сайт предназначен только для личного доступа. Если перед Nginx также стоит CDN или другой прокси, стандартный лимит будет считать IP этого прокси; при необходимости отдельно настрой доверенные proxy-адреса для модуля real IP, не доверяй заголовкам от произвольных клиентов.
