/**
 * Implementations of the methods declared by `conference.schema.yaml`, and the two formal
 * checks its schema names (`within-dates`, `no-overlap`): deterministic functions of the
 * documents, which return a verdict and its witnesses.
 */
import type { FormalResult, MarkdownObject, MdHierarchyEngine } from "../../src/index.ts";
import { registerShared } from "../shared/runtime.ts";

const minutes = (n: number): number => n * 60_000;
const time = (o: MarkdownObject, field: string): number => Date.parse(String(o.get(field)));

export function registerConference(engine: MdHierarchyEngine): void {
  registerShared(engine);

  engine.registerCheck("within-dates", (conference): FormalResult => {
    const first = String(conference.get("starts"));
    const last = String(conference.get("ends"));
    const outside = conference.childrenOf("Session", true).filter((session) => {
      const day = (field: string): string => String(session.get(field)).slice(0, 10);
      return day("starts") < first || day("ends") > last;
    });
    const result: FormalResult = { ok: outside.length === 0 };
    if (!result.ok) {
      result.message = `Sessions outside ${first}…${last}: ${outside.map((s) => s.title).join(", ")}.`;
      result.witnesses = outside.map((s) => [s.filePath ?? s.path]);
    }
    return result;
  });

  engine.registerCheck("no-overlap", (session): FormalResult => {
    const talks = session.childrenOf("Talk").sort((a, b) => time(a, "starts") - time(b, "starts"));
    const problems: string[] = [];
    const witnesses: string[][] = [];
    talks.forEach((talk, i) => {
      const start = time(talk, "starts");
      const end = start + minutes(Number(talk.get("duration")));
      if (start < time(session, "starts") || end > time(session, "ends")) {
        problems.push(`"${talk.title}" is outside the session`);
        witnesses.push([talk.filePath!]);
      }
      const next = talks[i + 1];
      if (next && time(next, "starts") < end) {
        problems.push(`"${talk.title}" overlaps "${next.title}"`);
        witnesses.push([talk.filePath!, next.filePath!]);
      }
    });
    const result: FormalResult = { ok: problems.length === 0 };
    if (problems.length) Object.assign(result, { message: problems.join("; "), witnesses });
    return result;
  });

  engine.registerMethod("Conference", "program", (conference) =>
    conference
      .childrenOf("Session")
      .map((session) => {
        const talks = session
          .childrenOf("Talk")
          .sort((a, b) => time(a, "starts") - time(b, "starts"))
          .map((talk) => {
            const at = String(talk.get("starts")).slice(11, 16);
            const speakers = talk
              .resolveAll("speakers")
              .map((s) => s.title)
              .join(", ");
            return `  ${at}  ${talk.title} — ${speakers} (${talk.get("format")}, ${talk.get("language")})`;
          });
        return [`${session.title} · ${session.get("room")}`, ...talks].join("\n");
      })
      .join("\n\n"),
  );

  engine.registerMethod("Talk", "originalAbstract", (talk) => ({ abstract: talk.lead }));
}
