import { Router } from "express";
import { z } from "zod";
import { channelState, newChannel, type Channels } from "./channels.js";

const id = z.coerce.number().int();
const teamParam = z.object({ teamId: id });
const channelParams = teamParam.extend({ id });

/** Mounted under a team. */
export function channelRoutes(channels: Channels) {
  const router = Router({ mergeParams: true });
  router.get("/", async (req, res) => {
    res.json(await channels.list(res.locals.user, teamParam.parse(req.params).teamId));
  });
  router.post("/", async (req, res) => {
    res.status(201).json(await channels.add(res.locals.user, teamParam.parse(req.params).teamId, newChannel.parse(req.body)));
  });
  router.patch("/:id", async (req, res) => {
    const { teamId, id } = channelParams.parse(req.params);
    await channels.setEnabled(res.locals.user, teamId, id, channelState.parse(req.body).isEnabled);
    res.status(204).end();
  });
  router.delete("/:id", async (req, res) => {
    const { teamId, id } = channelParams.parse(req.params);
    await channels.remove(res.locals.user, teamId, id);
    res.status(204).end();
  });
  router.post("/:id/test", async (req, res) => {
    const { teamId, id } = channelParams.parse(req.params);
    await channels.test(res.locals.user, teamId, id);
    res.status(204).end();
  });
  return router;
}
