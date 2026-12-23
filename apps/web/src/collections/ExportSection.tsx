import { useMutation } from "@tanstack/react-query";
import { api, type Collection } from "../lib/api";

type Props = {
  token: string;
  collection: Pick<Collection, "id" | "name" | "requests">;
  /** The server leaves typed credentials out for people who only see the collection in the marketplace. */
  fromMarketplace?: boolean;
};

export function ExportSection({ token, collection, fromMarketplace = false }: Props) {
  const download = useMutation({
    mutationFn: async () => save(await api.exportCollection(token, collection.id), `${fileName(collection.name)}.postman_collection.json`),
  });
  return (
    <>
      <h2>Export</h2>
      <p className="muted">
        Downloads the newest version of every request as a Postman v2.1 file. Environments are not in it.
        {!fromMarketplace && " Credentials typed into a request are, so check before you pass it on."}
        {collection.requests.some((r) => r.method === "GRPC") && " Its gRPC requests are left out, because the format has no place for them."}
      </p>
      <button className="button" disabled={download.isPending} onClick={() => download.mutate()}>
        Download Postman file
      </button>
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
