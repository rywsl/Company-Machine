import { tr } from "../translations";
import { useLocale } from "../locale";
import { useRef, useState, type ChangeEvent } from "react";
import { projectUploadFiles, type ProjectUploadFile } from "../project-upload";

export function ProjectUploadPicker({ disabled, uploading, onUpload }: {
  disabled: boolean;
  uploading: boolean;
  onUpload: (entries: ProjectUploadFile[]) => void;
}) {
  const locale = useLocale();
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<ProjectUploadFile[]>([]);
  const [summary, setSummary] = useState("");
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files;
    if (!files?.length) return;
    const selected = projectUploadFiles(files);
    const skipped = files.length - selected.length;
    const folder = files[0].webkitRelativePath?.split("/")[0];
    const label = folder || (selected.length === 1 ? selected[0].file.name : "");
    setEntries(selected);
    setSummary(selected.length
      ? [label, tr(locale, "已选择 {0} 个文件", selected.length), skipped ? tr(locale, "已跳过 {0} 个文件", skipped) : ""].filter(Boolean).join(" · ")
      : tr(locale, "没有可上传的文件，请重新选择。"));
    event.currentTarget.value = "";
  };
  return (
    <div className="project-upload-picker">
      <div className="file-picker-card">
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => folderInput.current?.click()}>{tr(locale, "选择文件夹")}</button>
        <input hidden ref={folderInput} type="file" multiple {...{ webkitdirectory: "" }} onChange={choose} />
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => filesInput.current?.click()}>{tr(locale, "选择文件")}</button>
        <input hidden ref={filesInput} type="file" multiple onChange={choose} />
        <small role="status">{summary || tr(locale, "上传前请确认项目中没有密钥或其他私密文件。")}</small>
      </div>
      <button type="button" className="primary-button" disabled={!entries.length || disabled} onClick={() => onUpload(entries)}>
        {uploading ? tr(locale, "上传中…") : tr(locale, "上传并继续")}
      </button>
    </div>
  );
}
