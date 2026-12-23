import { CloseIcon } from "../layout/icons";
import type { Param } from "./query";

/** An editable key/value table. Typing in the empty last row adds a row. */
export function ParamTable({ noun, rows, onChange }: { noun: string; rows: Param[]; onChange: (rows: Param[]) => void }) {
  const blank: Param = { key: "", value: "", enabled: true };

  function update(index: number, patch: Partial<Param>) {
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
          <th>Value</th>
          <th aria-label="Remove" />
        </tr>
      </thead>
      <tbody>
        {[...rows, blank].map((row, i) => {
          const label = `${noun} ${i + 1}`;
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
              <td>
                <input aria-label={`${label} value`} placeholder={isNew ? "Value" : ""} value={row.value} onChange={(e) => update(i, { value: e.target.value })} />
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
