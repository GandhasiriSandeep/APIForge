import { Router } from "express";
import { z } from "zod";
import { environmentContent, newEnvironment, type Environments } from "./environments.js";

const id = z.coerce.number().int();

export function environmentRoutes(environments: Environments) {
  const router = Router();
  router.get("/", async (_req, res) => {
    res.json(await environments.list(res.locals.user));
  });
  router.post("/", async (req, res) => {
    res.status(201).json(await environments.create(res.locals.user, newEnvironment.parse(req.body)));
  });
  router.put("/:id", async (req, res) => {
    res.json(await environments.save(res.locals.user, id.parse(req.params.id), environmentContent.parse(req.body)));
  });
  router.delete("/:id", async (req, res) => {
    await environments.remove(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });
  return router;
}
