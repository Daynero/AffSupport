# Data Model: Soty без агента

Серверних сутностей немає. Усе нижче — клієнтські типи.

## AgentMode

`'pending' | 'ready' | 'none' | 'lost' | 'action'`

| Режим     | Умова                                                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending` | перша перевірка ще не дала результату                                                                                                                    |
| `ready`   | `connected` і контракт сумісний                                                                                                                          |
| `action`  | `connection_blocked`, `entitlement_blocked`, `agent_update_required`, `web_update_required`, `pairing_required`, або `connected` з несумісним контрактом |
| `lost`    | не `connected`, але `connectedOnce`                                                                                                                      |
| `none`    | не `connected` і не було в цій вкладці                                                                                                                   |

Перехід: поки `connection ∈ {checking, connecting}`, показаний режим — останній усталений (`pending`, якщо усталеного ще не було).

## ActionContext (доповнення)

- `storageBackend: 'drive' | 'r2'` — для вердикту скачування.
- `agentAvailability` — без змін; панель виділення передає справжнє значення.

## UnavailableReason (доповнення)

- `AGENT_REQUIRED_FOR_SIZE` — браузер не подужає цей файл (Drive понад 32 МБ; R2 «очищене» понад межу чи контейнер, який браузер не чистить).

Замок агента = причина ∈ {`AGENT_REQUIRED`, `AGENT_UPDATE_REQUIRED`, `AGENT_REQUIRED_FOR_SIZE`}. Решта причин — звичайне `disabled`.

## Збережене в браузері

- `soty.agentInvite.dismissed` = `'1'` — запрошення на головній закрито.
