import { tr } from "../translations";
import { documentLocale, useLocale } from "../locale";
import type { ReactElement } from "react";
import type { BusinessRunParameter, BusinessRunParameterValue } from "../types";

const booleanChoices = [true, false];

function parameterChoices(field: BusinessRunParameter) {
  return field.choices ?? (field.type === "boolean" ? booleanChoices : undefined);
}

function choiceLabel(value: BusinessRunParameterValue, locale = documentLocale()) {
  return value === true ? tr(locale, "是") : value === false ? tr(locale, "否") : String(value);
}

export function readBusinessRunParameters(fields: BusinessRunParameter[], values: Record<string, string>, hasMaterialInputs: boolean) {
  if (hasMaterialInputs && !fields.some(({ key }) => (values[key] ?? "") !== "")) return undefined;

  const entries: Array<[string, BusinessRunParameterValue]> = [];
  for (const field of fields) {
    const value = values[field.key] ?? "";
    if (!value || (field.type === "string" && !value.trim())) {
      if (field.required) throw new Error(tr(documentLocale(), "请填写{0}", field.label));
      continue;
    }
    const choices = parameterChoices(field);
    if (choices) {
      const choice = choices[Number(value)];
      if (choice === undefined) throw new Error(tr(documentLocale(), "请选择有效的{0}", field.label));
      entries.push([field.key, choice]);
    } else if (field.type === "number" || field.type === "integer") {
      const number = Number(value);
      if (!Number.isFinite(number) || (field.type === "integer" && !Number.isInteger(number))) {
        throw new Error(tr(documentLocale(), "请输入有效的{0}（{1}）", field.type === "integer" ? tr(documentLocale(), "整数") : tr(documentLocale(), "数字"), field.label));
      }
      entries.push([field.key, number]);
    } else {
      entries.push([field.key, value]);
    }
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function BusinessRunParameters({
  fields,
  values,
  disabled,
  onChange,
}: {
  fields: BusinessRunParameter[];
  values: Record<string, string>;
  disabled: boolean;
  onChange: (key: string, value: string) => void;
}): ReactElement {
  const locale = useLocale();
  return (
    <fieldset className="business-run-parameters" disabled={disabled}>
      <legend>{tr(locale, "运行参数")}</legend>
      <div className="business-run-parameter-fields">
        {fields.map((field) => {
          const choices = parameterChoices(field);
          const value = values[field.key] ?? "";
          return (
            <label key={field.key} className="config-field">
              <span>{field.label}{field.required && <small>{tr(locale, "（必填）")}</small>}</span>
              {choices ? (
                <select value={value} onChange={(event) => onChange(field.key, event.currentTarget.value)}>
                  <option value="">{tr(locale, "请选择")}</option>
                  {choices.map((choice, index) => <option key={index} value={index}>{choiceLabel(choice, locale)}</option>)}
                </select>
              ) : (
                <input
                  type={field.type === "string" ? "text" : field.type === "date" ? "date" : "number"}
                  step={field.type === "number" ? "any" : undefined}
                  minLength={field.minLength}
                  maxLength={field.maxLength}
                  min={field.minimum}
                  max={field.maximum}
                  value={value}
                  onChange={(event) => onChange(field.key, event.currentTarget.value)}
                />
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
