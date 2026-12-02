# Contract: замок агента

## `lib/agent-mode.ts`

```ts
type AgentMode = 'pending' | 'ready' | 'none' | 'lost' | 'action';
function agentMode(input: {
  connection: ConnectionState;
  connectedOnce: boolean;
  compatible: boolean;
}): AgentMode | null; // null = перехідний стан, тримати попередній
function useAgentMode(scope?: 'teamWorkspace' | SotyToolId): AgentMode;
function canInstallAgentHere(): boolean;
```

## `agent-lock/AgentLockProvider.tsx`

```ts
interface AgentLock {
  mode: AgentMode;
  /** true, коли дію агента зараз не можна запустити. */
  locked: boolean;
  /** Відкриває одне пояснення. Нічого не запускає. */
  explain(what: { subject: string; reason?: 'missing' | 'update' | 'size' }): void;
}
function useAgentLock(scope?: 'teamWorkspace' | SotyToolId): AgentLock;
```

- Один екземпляр пояснення на застосунок.
- Агент підключився, поки пояснення відкрите → воно закривається; дія сама не запускається.
- На телефоні пояснення без кнопок встановлення.

## `components/ui`

- `MenuItem.locked?: boolean` — позначка замка, пункт натискний, `note` показано. Несумісне з `disabled`.
- `Button` `locked?: boolean` — та сама позначка; кнопка натискна; `aria-description` несе причину.

## Правило поверхонь

| Причина недоступності    | Меню                 | Панель виділення / перегляд | Значки при наведенні |
| ------------------------ | -------------------- | --------------------------- | -------------------- |
| замок агента             | `locked` + причина   | `locked` + причина          | сховано              |
| немає прав               | відсутнє             | відсутнє                    | сховано              |
| інше (кошик, не готовий) | `disabled` + причина | `disabled`                  | сховано              |

## `ToolSetupState`

Один компонент для всіх `runtime: 'agent'`. Діалог відкривається лише з кнопки.
