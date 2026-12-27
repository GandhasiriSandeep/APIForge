import { FilePicker } from "./FilePicker";
import { FormTable } from "./FormTable";
import { ParamTable } from "./ParamTable";
import type { BodyDraft, BodyType } from "./tabs";

export function BodyPane({ body, onChange }: { body: BodyDraft; onChange: (body: BodyDraft) => void }) {
  return (
    <>
      <div className="type-row">
        <select aria-label="Body type" value={body.type} onChange={(e) => onChange({ ...body, type: e.target.value as BodyType })}>
          <option value="none">No body</option>
          <option value="json">JSON</option>
          <option value="raw">Text</option>
          <option value="urlencoded">Form (URL-encoded)</option>
          <option value="form-data">Form-data (with files)</option>
          <option value="binary">File</option>
        </select>
      </div>
      {(body.type === "json" || body.type === "raw") && (
        <textarea aria-label="Request body" spellCheck={false} value={body.content} onChange={(e) => onChange({ ...body, content: e.target.value })} />
      )}
      {body.type === "urlencoded" && <ParamTable noun="Field" rows={body.fields} onChange={(fields) => onChange({ ...body, fields })} />}
      {body.type === "form-data" && <FormTable rows={body.form} onChange={(form) => onChange({ ...body, form })} />}
      {body.type === "binary" && (
        <FilePicker label="File to send" file={body.file} name={body.fileName} onChange={(file) => onChange({ ...body, file, fileName: file.name })} />
      )}
    </>
  );
}
