import { useMutation } from "@tanstack/react-query";
import { WarningList } from "./WarningList";
import { api, type Collection, type FileWarning } from "../lib/api";

type Props = {
  token: string;
  collection: Pick<Collection, "id" | "name" | "requests">;
  /** The server leaves typed credentials out for people who only see the collection in the marketplace. */
  fromMarketplace?: boolean;
};

export function ExportSection({ token, collection, fromMarketplace = false }: Props) {
  const download = useMutation({
    mutationFn: async (format: "postman" | "openapi"): Promise<FileWarning[]> => {
      if (format === "postman") {
        save(await api.exportCollection(token, collection.id), `${fileName(collection.name)}.postman_collection.json`);
        return [];
      }
      const { file, warnings } = await api.exportOpenApi(token, collection.id);
      save(file, `${fileName(collection.name)}.openapi.json`);
      return warnings;
    },
  });
  return (
    <>
      <h2>Export</h2>
      <p className="muted">
        Downloads the newest version of every request, as a Postman v2.1 collection or as an OpenAPI 3.0 description of the API. Environments are not in either.
        {!fromMarketplace && " Credentials typed into a request are in the Postman file. The OpenAPI file leaves out those under Auth and in headers, but not those in a URL or body. Check before you pass either on."}
        {collection.requests.some((r) => r.method === "GRPC") && " Its gRPC requests are left out, because the formats have no place for them."}
      </p>
      <div className="button-row">
        <button className="button" disabled={download.isPending} onClick={() => download.mutate("postman")}>
          Download Postman file
        </button>
        <button className="button" disabled={download.isPending} onClick={() => download.mutate("openapi")}>
          Download OpenAPI file
        </button>
      </div>
      {download.data && <WarningList warnings={download.data} />}
      {download.isError && <p role="alert">{download.error.message}</p>}
    </>
  );
}

/** Characters that Windows or macOS do not allow in a file name become dashes. */
const fileName = (name: string) => name.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-").slice(0, 100);

function save(content: object, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The browser needs the address a moment longer to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
