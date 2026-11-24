[English](../en/runtime.md) | [日本語](../ja/runtime.md) | [한국어](../ko/runtime.md) | [Français](../fr/runtime.md) | [Deutsch](../de/runtime.md) | [Español](../es/runtime.md) | [Português (BR)](../pt-BR/runtime.md) | **Русский** | [简体中文](../zh-CN/runtime.md)

# Среда выполнения

Эта страница описывает, что на самом деле работает: процессы, жизненные циклы заданий и запусков, изоляцию станции, место хранения состояния и способы за всем этим следить. В конце перечислены недоработки, обнаруженные при подготовке этой документации (2026-11-13).

<p align="center"><img src="../assets/station.svg" alt="Устройство станции" width="100%"></p>

## 1. Процессы

```mermaid
flowchart TB
    subgraph host["Хост"]
        cli["CLI factory<br/>(разовые команды)"]
        serve["factory serve<br/>(демон, единственный владелец)"]
        console["factory console<br/>127.0.0.1:8090, только чтение"]
        mcp["factory mcp --role foreman|reviewer<br/>(stdio)"]
        proxies["прокси исходящего трафика · прокси моделей<br/>(принадлежат serve)"]
        db[("$FACTORY_ROOT<br/>factory.db · cas/ · jobs/")]
    end
    subgraph docker["Docker (или LocalProvider)"]
        sb1["песочница станции<br/>машина + оператор + factoryctl"]
        sb2["сессия foreman / reviewer<br/>CLI агента в песочнице"]
    end
    cli --> db
    serve --> db
    console --> db
    mcp --> db
    serve -- готовит --> sb1
    serve -- надзирает --> sb2
    sb1 -- "factoryctl через почтовый ящик /factory/ctl" --> serve
    sb1 -- HTTP(S) --> proxies
    sb2 -- MCP поверх factoryctl --> mcp
```

- **CLI `factory`.** Каждая команда открывает `Context` в `$FACTORY_ROOT`, загружает снимок реестра, выполняет свою работу и завершается. `job run` и `line run` выполняются прямо в процессе команды; поэтому демонстрация из раздела [Начало работы](getting-started.md) обходится без демона.
- **`factory serve`.** Долгоживущий владелец фабрики. Он держит аренду (heartbeat в `$FACTORY_ROOT/serve.json`), запускает принадлежащие ему прокси и работает тактами. Ему нужен раздел `serve` в `$FACTORY_ROOT/factory.json`; без него он не запускается (`SERVE_CONFIG_MISSING`):

  ```json
  {"serve": {"tick_s": 2.0, "max_parallel_jobs": 4, "audit_every_s": 600,
             "canary_every_s": 86400, "docker_timeout_s": 60, "supervise": true}}
  ```

- **`factory console`.** Локальный веб-интерфейс только для чтения с аутентификацией по токену; слушает только `127.0.0.1`.
- **`factory mcp`.** Рабочий интерфейс бригадира (Foreman) и ревьюера, доступен только через stdio.

### Один такт `serve`

Каждый такт оформляется как `TickReport` и проходит эти фазы по порядку:

| Фаза | Что происходит |
|---|---|
| `epochs` | обновить действующие эпохи (активную и канареечную) |
| `recovered` | перехватить задания, у которых истекла аренда, например после сбоя (`mao.durable`) |
| `triggered` | сработать триггерам линий: поступление Bean, `cron`, `every` |
| `advanced` | продвинуть каждый идущий запуск линии (`LineRunner.tick`): развернуть динамические конструкции, отправить готовые узлы |
| `dispatched` / `finished` | передать задания планировщику в пределах `max_parallel_jobs`, собрать результаты |
| `governance` | продвинуть ChangeSet: проверка → теневой запуск → канарейка → активная эпоха, а также оценить безопасный режим |
| `audited` | запускать аудит инвариантов каждые `audit_every_s` секунд |
| `canaries` | запускать канарейки V4 каждые `canary_every_s` секунд |
| `wakes` | превратить сигналы в тикеты пробуждения; при `supervise: true` запустить для них сессии бригадира |

## 2. Жизненный цикл задания

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PROVISIONING
    PENDING --> SEALED: квитанция sink уже проверена
    PROVISIONING --> RUNNING
    RUNNING --> AWAITING_APPROVAL
    AWAITING_APPROVAL --> RUNNING: согласовано
    RUNNING --> GATING
    GATING --> SEALED: проверка пройдена
    GATING --> REJECTED: выходной контроль не пройден
    REJECTED --> PENDING: повтор с замечаниями
    PROVISIONING --> FAILED
    RUNNING --> FAILED
    GATING --> FAILED
    AWAITING_APPROVAL --> FAILED
    FAILED --> PENDING: повтор (с нуля / возобновление)
    REJECTED --> DEAD
    FAILED --> DEAD
    PENDING --> DEAD
    PROVISIONING --> DEAD
    RUNNING --> DEAD
    SEALED --> [*]
    DEAD --> [*]
```

Эти переходы в точности соответствуют `mao.jobs.EDGES`. `SEALED` и `DEAD` — конечные состояния. Лимит повторов берётся из `limits.retries` станции, а «мёртвое» задание попадает в очередь мёртвых писем (`factory schedule dlq`). Bean, из-за которого раз за разом падают нижестоящие задания, можно поместить в карантин (`factory schedule quarantine`).

**Запуски линий** проходят путь `PENDING → RUNNING → SUCCEEDED`. Сбой проходит через `FAILING → FAILED`, отмена — через `CANCELLING → CANCELLED`. Каждый узел проходит `WAITING → SUBMITTED → DONE`, `FAILED` или `SKIPPED`. Управляющие узлы (`map`, `switch`, `until`, `subline`, `plan`) сами никогда не отправляют задания. Вместо этого они создают дочерние узлы; например, шаги плана появляются как `<planner>/<step>`, скажем `plan/shout`.

## 3. Внутри станции

1. **Проверка на входе:** сопоставление типов, затем вычисление `requires` на реальных входных Bean.
2. **Подготовка:**
   - Входные данные материализуются только для чтения в `/factory/in/<port>/`.
   - Задание получает рабочий каталог с правом записи; при сбое он сохраняется, чтобы задание можно было возобновить.
   - Песочница работает без root, с `cap-drop ALL`, ограничениями CPU и памяти и без `docker.sock`.
3. **Brief:** оператор получает Station Brief, который состоит из контракта фабрики, шаблона задачи, контракта на выход, бюджета и политики согласования, а также замечаний после предыдущего отклонения, если они есть.
4. **Работа:**
   - CLI оператора работает в headless-режиме. Его единственный канал связи с хостом — `factoryctl` (`inputs`, `contract`, `check`, `submit`, `approval`, `budget`, `log`, `fail`, `harvest`, `mcp`), который пишет в почтовый ящик `/factory/ctl`.
   - Машинами-сервисами (форма B) управляет `ServiceGateway` хоста: *submit → poll → fetch*.
5. **Сбор и выходной контроль:**
   - Выходные данные собираются по правилам сбора или явным `submit`.
   - Выходной контроль проверяет структуру → валидаторы → выражения приёмки (MRL) → необязательного судью, после чего запечатывает результат или отклоняет его.
6. **Запечатывание:** полезная нагрузка уходит в CAS, а Bean, его история происхождения и отчёт выходного контроля — в `factory.db`.

**Сеть.** По умолчанию у станций нет сети. Политика может выдать уровень выхода в сеть: `providers`, `web_read`, `publish` (только для sink) или `ingress` (только для source). Трафик идёт через прокси исходящего трафика фабрики, который разрешает или запрещает каждый запрос по домену и методу. Вызовы моделей идут через прокси моделей, который подставляет ключ; ключи моделей никогда не попадают в песочницу.

**Sink** работают в две фазы (*propose*, затем *execute*) и идемпотентны. Прежде чем сделать что-либо во внешнем мире, sink резервирует квитанцию с ключом `idempotency_key`.

## 4. Состояние и хранение

```
$FACTORY_ROOT/
├── factory.json        эксплуатационная конфигурация: serve, сроки хранения, реестр управления …
├── factory.db          SQLite: jobs, runs, run_nodes, events, receipts, job_keys, epochs, changesets, wakes …
├── cas/sha256/…        блобы с адресацией по содержимому
├── jobs/<job-id>/      рабочие каталоги заданий
├── tmp/                песочницы, временное пространство выходного контроля
├── tools/factory/bin/  factoryctl (монтируется в песочницы только для чтения)
├── serve.json          heartbeat serve (владелец, такт, выполняемые задания)
└── console.token       токен доступа к консоли
```

| Бэкенд | По умолчанию | В продакшене | Переключение |
|---|---|---|---|
| Блобы (CAS) | локальная файловая система | S3 / MinIO с подписью SigV4 | `factory backend migrate`, записывается в `backend-active.json`; каждая команда читает этот указатель |
| Состояние | SQLite | PostgreSQL через `psql` (без зависимости от драйвера) | так же; `factory backend verify` проверяет копию |

За гигиену данных отвечают `factory gc [--dry-run]`, который применяет сроки хранения, tombstone-записи и очистку блобов, и `factory backup {create,verify,restore}`.

## 5. Наблюдаемость

| Инструмент | Что даёт |
|---|---|
| `factory status` | задания и запуски по состояниям, ожидающие согласования, расходы за сегодня, оповещения, здоровье `serve` и супервизора, безопасный режим |
| `factory metrics` | метрики в текстовом формате Prometheus |
| `factory events [--since] [--kind] [--limit]` | журнал событий только на добавление (`job.state`, `run.node`, `run.budget`, `sink.claimed`, `run.plan`, …) |
| `factory console` | те же данные в виде локальной веб-страницы |
| `factory bean lineage` / `factory cache explain` | почему существует Bean; почему задание было или не было взято из кеша |

## 6. Известные недоработки (2026-11-13)

Они обнаружены при прохождении пошагового сценария для этой документации. Это дефекты среды выполнения, а не решения документации, и они взяты на контроль для проектировщика и исполнителя. Руководства выше описывают задуманное поведение.

| # | Недоработка | Что вы увидите |
|---|---|---|
| 1 | Resolved in the current Bun baseline. Sink receipt publication, verification, idempotency and re-audit are wired through Runner. | Sink completion records a verified receipt and repeated keys are handled as duplicates. |
| 2 | Resolved in the current Bun baseline. Station and line execution paths use JobCache. | Cache hits are persisted and exposed by cache commands and run output. |
| 3 | Resolved in the current Bun baseline. Production Runner construction installs ServiceGateway. | Service stations execute submit, poll and fetch through the gateway. |
| 4 | Resolved in the current Bun baseline. Connector CLI provides receipt listing, inspection, verification, voiding and Source execution. | Operators can re-verify or void receipts and run Source stations from the CLI. |
