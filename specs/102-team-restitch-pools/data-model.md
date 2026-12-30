# 102 — Дані

Міграція `20270424120000_team_restitch_pools.sql`; зворотний крок — у `ROLLBACK.md`. Наявних рядків не міняє.

## Таблиці

| Таблиця                         | Рядок                                                                                                  | Ключ                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| `private.crew_restitch_sources` | файл або тека командного набору, у просторі голови: `slot` start/end, `kind`, `sort_order`, `added_by` | `home_id, slot, material_id` |
| `private.restitch_pool_choices` | вибір `own` / `both` / `shared` людини; `user_id` порожній — вибір простору                            | `team_id, user_id, slot`     |
| `private.restitch_pool_offs`    | спільний файл, який людина вимкнула, за вмістом: md5 картинки або content id відео                     | `user_id, content`           |

Перша має тригер `task_cleanup_reference_fence`; дві інші — рядки у `private.task_cleanup_exempt_tables()`.
Набори простору й людини лишаються в `public.team_restitch_sources`. `private.restitch_sources_all` — її
об'єднання з командними рядками, де `user_id` = `private.crew_pool_user()`.

## Основні функції

| Функція                                                | Що каже                                             |
| ------------------------------------------------------ | --------------------------------------------------- |
| `private.restitch_crew(team)`                          | простір голови, з якого береться; null — рівня нема |
| `private.restitch_pool_rule(team, person, slot)`       | чиї файли й за яким вибором                         |
| `private.restitch_pool_all` / `restitch_pool`          | файли з рівнем; перша — разом із вимкненими         |
| `private.catalog_restitch_person(catalog, old)`        | за ким каталог                                      |
| `private.space_variant_set_person(set)`                | за ким набір варіацій                               |
| `private.restitch_pools_basis(team, person, settings)` | що рівні додають до основи каталогу; null — нічого  |
| `private.reads_pool(user, source, material)`           | чи можна читати файл голови                         |
| `private.restitch_pool_freeze(team, member, slot)`     | записує чинний стан перед першою зміною             |

## RPC вебу

- `restitch_pools`, `restitch_pool_files`, `set_restitch_pool_choice`, `set_restitch_pool_off`,
  `save_my_restitch_sources`, `set_my_restitch_use_owner`, `draw_restitch_pool_screens`,
  `catalog_restitch_author` — для учасника простору.
- `crew_restitch_sources`, `set_crew_restitch_sources` — для тих, хто веде командний набір.

## RPC сервера

`service_draw_space_variant_restitch`, `service_draw_space_variant_tails` — за набором варіацій;
`service_draw_catalog_restitch`, `service_draw_catalog_tails` — за каталогом. Старі сигнатури лишились.

## Викладання

Міграція → edge `space-storage` → веб. Відкат — навпаки, і перед відкатами 20270423110000, 20270423100000,
20270422120000, 20270422110000.
