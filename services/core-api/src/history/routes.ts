import { Router } from "express";
import { z } from "zod";
import type { History } from "./history.js";

const id = z.coerce.number().int();
const page = z.object({ before: id.optional() });

export function historyRoutes(history: History) {
  const router = Router();
  router.get("/", async (req, res) => {
    res.json(await history.list(res.locals.user, page.parse(req.query).before ?? null));
  });
  router.delete("/", async (_req, res) => {
    await history.clear(res.locals.user);
    res.status(204).end();
  });
  router.get("/:id", async (req, res) => {
    res.json(await history.get(res.locals.user, id.parse(req.params.id)));
  });
  router.delete("/:id", async (req, res) => {
    await history.remove(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });
  return router;
}
