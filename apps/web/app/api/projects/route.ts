import { z } from "zod";
import { createProject, listProjects, listProposals, listRenders, Mode } from "@cutpilot/core";
import { body, fileUrl, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";

const Body = z.object({ mode: Mode, name: z.string().trim().max(120).default(""), brief: z.string().max(4000).default("") });

export async function GET() {
  return handle(() =>
    ok(
      listProjects().map((p) => ({
        id: p.id,
        name: p.name,
        mode: p.mode,
        brief: p.brief,
        updatedAt: p.updatedAt,
        versions: listRenders(p.id).length,
        suggestions: listProposals(p.id).filter((x) => x.status === "open").length,
        latest: p.latestRender
          ? {
              version: p.latestRender.version,
              thumb: fileUrl(p.latestRender.thumb),
              aspect: p.latestRender.timeline.aspect,
              duration: p.latestRender.duration,
            }
          : null,
      })),
    ),
  );
}

export async function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const p = createProject({ name: b.name || (b.mode === "edit" ? "Untitled edit" : "Untitled video"), mode: b.mode, brief: b.brief });
    return ok({ id: p.id }, { status: 201 });
  });
}
