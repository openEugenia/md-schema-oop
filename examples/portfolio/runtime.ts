/** Implementations of the methods declared by `portfolio.schema.yaml`. */
import type { MdHierarchyEngine } from "../../src/index.ts";
import { registerShared } from "../shared/runtime.ts";

export function registerPortfolio(engine: MdHierarchyEngine): void {
  registerShared(engine);

  engine.registerMethod("Portfolio", "bibliography", (self) =>
    self
      .childrenOf("biblio:Work")
      .sort((a, b) => Number(b.get("year")) - Number(a.get("year")))
      .map((work) => work.call<string>("toBibtex"))
      .join("\n\n"),
  );

  engine.registerMethod("Portfolio", "plainPitch", (self) => {
    const works = self.childrenOf("biblio:Work").map((w) => w.title);
    const first = self.lead.split(/(?<=\.)\s/)[0] ?? "";
    return {
      tagline: `${self.get("name")}, ${self.get("affiliation") ?? "independent author"}`,
      summary: `${first} Works: ${works.join("; ")}.`.trim(),
    };
  });
}
