/* global process */
import { existsSync } from "node:fs";
import { RENDER_DISK_PATH, missingRenderDisk } from "../database-url.js";
import prisma from "../db.server";

/**
 * GET /health: a quick public check of the production setup, without shop data.
 *
 * - persistentDisk: the database lives on the Render disk (/var/data). If false on
 *   Render, every deploy or restart deletes the shop session.
 * - database: the database answers.
 */
export const loader = async () => {
  let database = false;
  try {
    await prisma.session.count();
    database = true;
  } catch {
    database = false;
  }

  const onRender = Boolean(process.env.RENDER);
  const body = {
    ok: database && !missingRenderDisk(process.env),
    database,
    onRender,
    persistentDisk: onRender ? existsSync(RENDER_DISK_PATH) && !missingRenderDisk(process.env) : null,
  };
  return Response.json(body, { status: body.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
};
