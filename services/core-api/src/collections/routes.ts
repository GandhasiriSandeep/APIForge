import { Router } from "express";
import { z } from "zod";
import { folderChange, importedFile, named, newCollection, newFolder, newRequest, newVersion, requestChange, type Collections } from "./collections.js";
import { publication, search, type Marketplace } from "./marketplace.js";
import { toOpenApi } from "./openapi-export.js";
import { newPermission, type Permissions } from "./permissions.js";
import { toPostman } from "./postman-export.js";
import { newComment, type Versions } from "./versions.js";

const id = z.coerce.number().int();

export function collectionRoutes(collections: Collections, versions: Versions, permissions: Permissions, marketplace: Marketplace) {
  const router = Router();
  router.get("/collections", async (_req, res) => {
    res.json(await collections.tree(res.locals.user));
  });
  router.post("/collections", async (req, res) => {
    res.status(201).json(await collections.create(res.locals.user, newCollection.parse(req.body)));
  });
  router.post("/collections/import", async (req, res) => {
    res.status(201).json(await collections.importFile(res.locals.user, importedFile.parse(req.body)));
  });
  router.patch("/collections/:id", async (req, res) => {
    await collections.rename(res.locals.user, id.parse(req.params.id), named.parse(req.body).name);
    res.status(204).end();
  });
  router.delete("/collections/:id", async (req, res) => {
    await collections.remove(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });

  router.get("/collections/:id/export", async (req, res) => {
    res.json(await collections.exportFile(res.locals.user, id.parse(req.params.id), toPostman));
  });
  router.get("/collections/:id/export/openapi", async (req, res) => {
    res.json(await collections.exportFile(res.locals.user, id.parse(req.params.id), toOpenApi));
  });
  router.post("/collections/:id/fork", async (req, res) => {
    res.status(201).json(await collections.fork(res.locals.user, id.parse(req.params.id), newCollection.parse(req.body)));
  });
  router.get("/collections/:id/permissions", async (req, res) => {
    res.json(await permissions.list(res.locals.user, id.parse(req.params.id)));
  });
  router.post("/collections/:id/permissions", async (req, res) => {
    res.json(await permissions.grant(res.locals.user, id.parse(req.params.id), newPermission.parse(req.body)));
  });
  router.delete("/collections/:id/permissions/me", async (req, res) => {
    await permissions.leave(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });
  router.delete("/collections/:id/permissions/:permissionId", async (req, res) => {
    await permissions.revoke(res.locals.user, id.parse(req.params.id), id.parse(req.params.permissionId));
    res.status(204).end();
  });

  router.get("/collections/:id/publication", async (req, res) => {
    res.json(await marketplace.publicationOf(res.locals.user, id.parse(req.params.id)));
  });
  router.put("/collections/:id/publication", async (req, res) => {
    await marketplace.publish(res.locals.user, id.parse(req.params.id), publication.parse(req.body));
    res.status(204).end();
  });
  router.delete("/collections/:id/publication", async (req, res) => {
    await marketplace.unpublish(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });
  router.get("/marketplace", async (req, res) => {
    res.json(await marketplace.list(search.parse(req.query)));
  });
  router.get("/marketplace/:id", async (req, res) => {
    res.json(await marketplace.get(id.parse(req.params.id)));
  });
  router.get("/marketplace/requests/:id", async (req, res) => {
    res.json(await marketplace.getRequest(id.parse(req.params.id)));
  });

  router.post("/collections/:id/folders", async (req, res) => {
    res.status(201).json(await collections.addFolder(res.locals.user, id.parse(req.params.id), newFolder.parse(req.body)));
  });
  router.patch("/folders/:id", async (req, res) => {
    const folderId = id.parse(req.params.id);
    const change = folderChange.parse(req.body);
    if ("name" in change) await collections.renameFolder(res.locals.user, folderId, change.name);
    else await collections.moveFolder(res.locals.user, folderId, change.parentId);
    res.status(204).end();
  });
  router.delete("/folders/:id", async (req, res) => {
    await collections.removeFolder(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });

  router.post("/collections/:id/requests", async (req, res) => {
    res.status(201).json(await collections.addRequest(res.locals.user, id.parse(req.params.id), newRequest.parse(req.body)));
  });
  router.get("/requests/:id", async (req, res) => {
    res.json(await collections.getRequest(res.locals.user, id.parse(req.params.id)));
  });
  router.post("/requests/:id/versions", async (req, res) => {
    res.status(201).json(await collections.addVersion(res.locals.user, id.parse(req.params.id), newVersion.parse(req.body)));
  });
  router.get("/requests/:id/versions", async (req, res) => {
    res.json(await versions.list(res.locals.user, id.parse(req.params.id)));
  });
  router.get("/requests/:id/versions/:number", async (req, res) => {
    res.json(await versions.get(res.locals.user, id.parse(req.params.id), id.parse(req.params.number)));
  });
  router.post("/requests/:id/versions/:number/comments", async (req, res) => {
    const { body } = newComment.parse(req.body);
    res.status(201).json(await versions.addComment(res.locals.user, id.parse(req.params.id), id.parse(req.params.number), body));
  });
  router.delete("/requests/:id/versions/:number/comments/:commentId", async (req, res) => {
    await versions.removeComment(res.locals.user, id.parse(req.params.id), id.parse(req.params.number), id.parse(req.params.commentId));
    res.status(204).end();
  });
  router.patch("/requests/:id", async (req, res) => {
    const requestId = id.parse(req.params.id);
    const change = requestChange.parse(req.body);
    if ("name" in change) await collections.renameRequest(res.locals.user, requestId, change.name);
    else await collections.moveRequest(res.locals.user, requestId, change.folderId);
    res.status(204).end();
  });
  router.delete("/requests/:id", async (req, res) => {
    await collections.removeRequest(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });
  return router;
}
