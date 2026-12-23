import { CloseIcon } from "../layout/icons";
import { FilePicker } from "./FilePicker";
import type { FormRow } from "./tabs";

/** Like ParamTable, but each row holds text or a file. */
export function FormTable({ rows, onChange }: { rows: FormRow[]; onChange: (rows: FormRow[]) => void }) {
  const blank: FormRow = { key: "", value: "", enabled: true, isFile: false };

  function update(index: number, patch: Partial<FormRow>) {
    const next = [...rows];
    next[index] = { ...(rows[index] ?? blank), ...patch };
    onChange(next);
  }

  return (
    <table className="params">
      <thead>
        <tr>
          <th aria-label="Enabled" />
          <th>Key</th>
          <th className="kind">Type</th>
          <th>Value</th>
          <th aria-label="Remove" />
        </tr>
      </thead>
      <tbody>
        {[...rows, blank].map((row, i) => {
          const label = `Field ${i + 1}`;
          const isNew = i === rows.length;
          return (
            <tr key={i} className={row.enabled ? undefined : "off"}>
              <td>
                {!isNew && (
                  <input type="checkbox" aria-label={`${label} enabled`} checked={row.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} />
                )}
              </td>
              <td>
                <input aria-label={`${label} key`} placeholder={isNew ? "Key" : ""} value={row.key} onChange={(e) => update(i, { key: e.target.value })} />
              </td>
              <td className="kind">
                <select
                  aria-label={`${label} type`}
                  value={row.isFile ? "file" : "text"}
                  onChange={(e) => update(i, { isFile: e.target.value === "file", value: "", file: undefined })}
                >
                  <option value="text">Text</option>
                  <option value="file">File</option>
                </select>
              </td>
              <td>
                {row.isFile ? (
                  <FilePicker label={`${label} file`} file={row.file} name={row.value} onChange={(file) => update(i, { file, value: file.name })} />
                ) : (
                  <input aria-label={`${label} value`} placeholder={isNew ? "Value" : ""} value={row.value} onChange={(e) => update(i, { value: e.target.value })} />
                )}
              </td>
              <td>
                {!isNew && (
                  <button className="icon-button" aria-label={`Remove ${label.toLowerCase()}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                    <CloseIcon />
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
