# 封存业务依赖的数据

Registry 根目录的 business-resources.json 声明每条产线的数据资源。归档读取导出所冻结的 Registry 文件，并验证该文件的 SHA-256。同一系统可以通过业务 metadata 的 businessResources 声明资源。两个位置都有声明时必须一致。

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

运行服务和 CLI 的宿主通过 MAO_BUSINESS_RESOURCE_CONFIG 指向管理方提供的 JSON 配置。bindings 以源业务系统 ID 和资源 ID 索引。示例中的环境变量名按部署填写。

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

多个外部资源一起封存时，acquire 应在返回成功前暂停并排空涉及业务、数据库和 Wiki 的写入。采集和发布也应在这个范围内。release 负责恢复写入。参数来自宿主配置，导入的归档只携带数据。没有这个写入屏障时，多个已配置的外部资源会列为待绑定，选择包含必需资源的完整归档会报错。

PostgreSQL 默认使用 rows 模式。源端使用只读可重复读事务，目标由应用的 schema 初始化命令预先建表，表须为空。tables 按外键依赖先父后子排列，identity 使用主键或非空唯一键。独享表可以省略 scopeColumn 和 scopeValue，共享表需要在每张表上声明业务范围。各列用 PostgreSQL 的文本表示导出，恢复由目标类型检查后再核对行数和内容摘要。redact 只列允许替换为脱敏占位值的文本列，主键和范围列由适配器保护。

独立数据库和独立 schema 可分别使用 native-database 或 native-schema。完整归档使用 pg_dump 生成原始归档，源端可提供 dumpCommand 的 argv，目标端可提供 restoreCommand 的 argv。恢复时使用目标 DSN 指定的空库。native-schema 需要源和目标使用相同的 schema 名称，pg_restore 会建 schema 和表。原生文件包含会在数据库中执行的定义。源端和目标可通过 signingKeyEnv 预先绑定同一个 Base64 编码的至少 32 字节的密钥，目标会自动校验 HMAC 摘要。单次导入也可以用 trustedDumpDigest 登记通过可信通道取得的文件摘要。

业务 CAS 已登记的文件随平台导出。数据库引用的外部文件还可登记一个 files 资源，并把它加入数据库资源的 dependsOn。源 files 为包含 key、绝对 path 及可选 text 标志的列表。目标 directory 指向独立目录，目标 files 列出同一组 key。适配器先核验字节摘要，再一次性发布目录。标明为文本的文件可以通过业务 Harness 审查和脱敏，二进制文件可在完整归档中迁移。

Wikibase 使用 MediaWiki 的修订接口。登记清单需包含实体关系使用的本地 Q/P 依赖。可用 itemPrefix、itemNamespace、propertyPrefix 和 propertyNamespace 对齐部署的实体命名空间。目标使用独立 Wiki，将 Wikibase 的 allowEntityImport 设为 true，归档账号需具备编辑以及上传 XML 的 importupload 权限。XML 恢复保留实体标题、历史内容与原时间戳。导入者在目标以归档身份记录，MediaWiki 还会添加导入日志修订。media 可额外登记 Wiki 本地上传文件，使用完整归档时纳入文件字节，目标账号需具备 upload 权限。检索服务由目标 Wiki 部署重建。

默认分享包对结构化内容运行已配置的业务 Harness 审查。目标资源仅在校验通过后标记恢复完成。若分享包省略了资源，目标可以预先准备对应数据，并在受信任的 target 设置 adoptExisting 为 true 后执行重绑。适配器检查数据资源可访问及其声明范围，平台保留待验收状态直至所需资源齐全。

迁入的业务再次导出时，优先使用本机新业务 ID 下已配置的 source。也可以继续使用首次导入时已校验的 target。平台会核对该 target 的配置摘要，用它读取买方当前的数据。部署方更改目标配置后，可在买方的新业务 ID 下登记当前 source。多个资源一起导出时，写入屏障也使用新业务 ID。通过 files 适配器重导出分享包时，目标配置的 textFiles 列出允许审查的文本文件键。

若待验收列表包含以 `platform/` 开头的缺项，请从包含该状态的工厂导出覆盖缺项的新归档，再导入。资源重绑适用于外部资源。

部署方可在宿主配置的 adapterModules 按适配器名登记受信任本地模块的绝对路径。模块以默认导出实现 ExternalResourceAdapter，包含 version、capture、restore 及可选 verifyBinding。源与目标配置格式有差异时，可实现 captureBinding 来转换已安装的目标配置。平台只从宿主登记加载模块。适配器将快照写入平台提供的临时目录，并对分享包的所有内容调用 review 后再返回文件列表。恢复方法负责在独立资源中校验并发布结果，并用 restoreKey 保证同一次安装可以重试。
