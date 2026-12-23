export function isDuplicateKey(err: unknown) {
  return err instanceof Error && "code" in err && err.code === "ER_DUP_ENTRY";
}
