import { Router } from "express";
import { z } from "zod";
import { memberRole, newMember, teamInput, type Teams } from "./teams.js";

const id = z.coerce.number().int();

export function teamRoutes(teams: Teams) {
  const router = Router();
  router.get("/", async (_req, res) => {
    res.json(await teams.list(res.locals.user));
  });
  router.post("/", async (req, res) => {
    res.status(201).json(await teams.create(res.locals.user, teamInput.parse(req.body)));
  });
  router.get("/:id", async (req, res) => {
    res.json(await teams.get(res.locals.user, id.parse(req.params.id)));
  });
  router.patch("/:id", async (req, res) => {
    res.json(await teams.rename(res.locals.user, id.parse(req.params.id), teamInput.parse(req.body)));
  });
  router.delete("/:id", async (req, res) => {
    await teams.remove(res.locals.user, id.parse(req.params.id));
    res.status(204).end();
  });

  // Changes to members answer with the team as it is afterwards.
  router.post("/:id/members", async (req, res) => {
    const teamId = id.parse(req.params.id);
    await teams.addMember(res.locals.user, teamId, newMember.parse(req.body));
    res.status(201).json(await teams.get(res.locals.user, teamId));
  });
  router.put("/:id/members/:userId", async (req, res) => {
    const teamId = id.parse(req.params.id);
    await teams.setRole(res.locals.user, teamId, id.parse(req.params.userId), memberRole.parse(req.body).role);
    res.json(await teams.get(res.locals.user, teamId));
  });
  router.delete("/:id/members/:userId", async (req, res) => {
    await teams.removeMember(res.locals.user, id.parse(req.params.id), id.parse(req.params.userId));
    res.status(204).end();
  });
  return router;
}
