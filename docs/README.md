# Leefy — страница проекта

Статичная страница для GitHub Pages: лендинг с описанием, живыми скриншотами и ссылками на
репозиторий и Releases.

**Опубликованная страница:** https://skv1nz.github.io/leefy/

## Публикация

1. Страница лежит в папке `docs/` ветки `main`.
2. В настройках репозитория: **Pages → Build and deployment → Deploy from a branch**.
3. Ветка `main`, папка `/docs`.
4. После первого деплоя страница доступна по адресу `https://skv1nz.github.io/leefy/`.

## Скриншоты

Сняты с работающего приложения, не макеты:

- `app.jpg` — «Древо музыки»;
- `player.jpg` — полноэкранный плеер с текстом;
- `equalizer.jpg` — 10-полосный эквалайзер;
- `icon.png` — логотип проекта.

## Ссылки в приложении

Кнопка GitHub в Discord Rich Presence и проверка обновлений ведут на
`https://github.com/skv1nz/leefy`. Константы заданы в `desktop/app/main.js`
(рабочая копия) и переносятся в `desktop/Leefy/resources/app/main.js` при сборке.
Их можно переопределить переменными окружения `LEEFY_GITHUB_URL` и `LEEFY_UPDATE_REPO`.

## Атрибуция

Иконка проекта — фирменный логотип Leefy (два листа).
