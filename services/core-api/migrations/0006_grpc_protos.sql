-- The .proto files of a gRPC request, as [{ name, content }]. They are small
-- text and belong to a version, so they are kept with it and not in MinIO.
-- That leaves proto_files and proto_file_id unused.
ALTER TABLE api_versions ADD COLUMN grpc_protos JSON NULL AFTER grpc_method;
