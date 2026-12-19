import { locales, type Locale } from "../../shared/locales";
import { statusLabel } from "./status-labels";
import { tr } from "./translations";

export type LineagePage = {
  edges: { source_id: string; target_id: string; relation: string }[];
  truncated?: boolean;
};

export function lineageQuery(id: string) {
  return "/api/v1/lineage?" + new URLSearchParams({resourceId: id, direction: "both", depth: "5", limit: "64"});
}

export function lineageVersion(id: string, page: LineagePage) {
  const run = id.startsWith("run:");
  const version = page.edges.find(edge => edge.target_id === id && (run
    ? edge.relation === "frozen" && edge.source_id.startsWith("release:")
    : edge.relation === "implementation" && edge.source_id.startsWith("revision:")));
  return version?.source_id.slice(version.source_id.indexOf(":")+1);
}

// Keep resource IDs verbatim after translating only their structural prefix.
type Labels<T extends readonly string[]> = { readonly [I in keyof T]: string };
const terms: Record<string, Labels<typeof locales>> = {
  partial: ["仅显示部分关联记录", "Some links are omitted", "一部の関連記録のみ表示", "일부 연결 기록만 표시됨", "Certains liens sont masqués", "Nur ein Teil der Verknüpfungen ist sichtbar", "Solo se muestran algunos vínculos", "Apenas alguns vínculos são exibidos", "Показана часть связей"],
  registry: ["Registry 快照", "Registry snapshot", "レジストリのスナップショット", "레지스트리 스냅샷", "Instantané du registre", "Registry-Snapshot", "Instantánea del registro", "Instantâneo do registro", "Снимок реестра"],
  "registry-line": ["生产配方", "Production recipe", "生産レシピ", "생산 레시피", "Recette de production", "Produktionsrezept", "Receta de producción", "Receita de produção", "Производственная рецептура"],
  "registry-commit": ["Registry 提交", "Registry commit", "レジストリのコミット", "레지스트리 커밋", "Commit du registre", "Registry-Commit", "Commit del registro", "Commit do registro", "Коммит реестра"],
  "registry-execution": ["执行快照", "Execution snapshot", "実行スナップショット", "실행 스냅샷", "Instantané d’exécution", "Ausführungs-Snapshot", "Instantánea de ejecución", "Instantâneo de execução", "Снимок выполнения"],
  "registry-validation": ["验证快照", "Validation snapshot", "検証スナップショット", "검증 스냅샷", "Instantané de validation", "Validierungs-Snapshot", "Instantánea de validación", "Instantâneo de validação", "Снимок проверки"],
  recipe: ["使用配方", "Uses recipe", "使用レシピ", "적용 레시피", "Recette utilisée", "Verwendetes Rezept", "Receta utilizada", "Receita utilizada", "Используемая рецептура"],
  active: ["生效版本", "Active version", "有効なバージョン", "활성 버전", "Version active", "Aktive Version", "Versión activa", "Versão ativa", "Активная версия"],
  candidate: ["候选版本", "Candidate version", "候補バージョン", "후보 버전", "Version candidate", "Versionskandidat", "Versión candidata", "Versão candidata", "Версия-кандидат"],
  resolves: ["解析来源", "Resolved from", "解決元", "확인된 출처", "Source résolue", "Aufgelöste Quelle", "Origen resuelto", "Origem resolvida", "Источник разрешения"],
  "external-reference": ["外部引用", "External reference", "外部参照", "외부 참조", "Référence externe", "Externe Referenz", "Referencia externa", "Referência externa", "Внешняя ссылка"],
  task: ["任务", "Task", "タスク", "작업", "Tâche", "Aufgabe", "Tarea", "Tarefa", "Задача"],
  allocation: ["执行分配", "Allocation", "実行割り当て", "실행 할당", "Affectation", "Zuweisung", "Asignación", "Alocação", "Назначение"],
  checkpoint: ["检查点", "Checkpoint", "チェックポイント", "체크포인트", "Point de reprise", "Prüfpunkt", "Punto de control", "Ponto de controle", "Контрольная точка"],
  publication: ["生产发布", "Publication", "本番公開", "운영 배포", "Publication", "Veröffentlichung", "Publicación", "Publicação", "Публикация"],
  release: ["运行版本", "Run version", "実行バージョン", "실행 버전", "Version exécutée", "Ausführungsversion", "Versión de ejecución", "Versão de execução", "Версия запуска"],
  contract: ["生产契约", "Production contract", "生産契約", "생산 계약", "Contrat de production", "Produktionsvertrag", "Contrato de producción", "Contrato de produção", "Производственный контракт"],
  effect: ["外部操作", "External action", "外部操作", "외부 작업", "Action externe", "Externe Aktion", "Acción externa", "Ação externa", "Внешнее действие"],
  parent: ["父版本", "Parent version", "親バージョン", "상위 버전", "Version parente", "Vorgängerversion", "Versión anterior", "Versão anterior", "Родительская версия"],
  uses: ["依赖", "Dependency", "依存関係", "의존성", "Dépendance", "Abhängigkeit", "Dependencia", "Dependência", "Зависимость"],
  rollback: ["回滚来源", "Rollback source", "復元元", "롤백 원본", "Source de restauration", "Wiederherstellungsquelle", "Origen de reversión", "Origem da reversão", "Источник отката"],
  implementation: ["执行程序", "Implementation", "実行プログラム", "실행 프로그램", "Programme", "Programm", "Programa", "Programa", "Программа"],
  runtime: ["运行环境", "Runtime", "実行環境", "실행 환경", "Environnement", "Laufzeitumgebung", "Entorno de ejecución", "Ambiente de execução", "Среда выполнения"],
  derived: ["物料来源", "Input record", "入力元", "입력 출처", "Source des données", "Materialquelle", "Fuente del material", "Origem do material", "Исходные данные"],
  adopted: ["接管", "Takeover", "引き継ぎ", "인계", "Reprise", "Übernahme", "Relevo", "Retomada", "Перехват"],
  superseded: ["替换", "Replacement", "置き換え", "교체", "Remplacement", "Ersetzung", "Reemplazo", "Substituição", "Замена"],
};

const shared: Record<string, Parameters<typeof tr>[1]> = {
  "unit-run":"工位运行", machine:"机器", operator:"工位", run:"运行", business:"业务范围", artifact:"资产与物料",
  project:"项目", node:"节点", host:"主机", revision:"版本", graph:"产线结构", grant:"绑定资源", skill:"生效技能",
  "machine-commit":"源码版本", attempt:"尝试", basis:"基线", previous:"历史", activates:"已生效", published:"已生效",
  defined:"版本", consumed:"输入", executes:"工位执行", frozen:"版本", available:"可用", authorized:"已授权",
  allocated:"运行位置", location:"执行位置", executed:"工位执行", runs:"业务运行", receipt:"执行回执", owns:"归属项目",
  produced:"产物生成", output:"输出", call:"产物生成", dispatch:"派发", dispatched:"派发", proposed:"候选",
  state:"状态", file:"文件", held:"待处理", source:"源码版本",
  reviewed:"核对结论", reconciled:"核对结论", "git-projection":"源码版本", sealed:"封存"
};

function title(key:string, locale:Locale) {
  if (Object.hasOwn(terms,key)) return terms[key][locales.indexOf(locale)];
  if (Object.hasOwn(shared,key)) return tr(locale,shared[key]);
}

export function lineageRelation(key:string,locale:Locale) {
  const name=title(key,locale);
  if(name)return name;
  const text = statusLabel(key==="fulfilled"?"completed":key,locale);
  return text === key ? tr(locale,"血缘") : text;
}

export function lineageNode(id:string,locale:Locale) {
  const split=id.indexOf(":");
  const name=split>0 && title(id.slice(0,split),locale);
  return name ? name+" "+id.slice(split+1) : id;
}
