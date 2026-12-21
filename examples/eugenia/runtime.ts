/**
 * Implementations of the methods declared by `eugenia.schema.yaml`: the behaviour of the
 * Eugenia data model (packages/core of eugenia), written once against the generic objects.
 */
import { boldParts, type MarkdownObject, type MdHierarchyEngine } from "../../src/index.ts";
import { registerShared } from "../shared/runtime.ts";

export function registerEugenia(engine: MdHierarchyEngine): void {
  registerShared(engine);

  engine.registerMethod("Category", "outline", (category) =>
    category.children.filter((c) => c.is("Category") || c.is("Knowledge")).map((c) => c.title),
  );

  engine.registerMethod("Category", "plainDescription", (category) => {
    const outline = category.call<string[]>("outline");
    const intro = category.lead.split(/\n\n/)[0]?.replace(/\s+/g, " ").trim();
    return {
      description: [intro, outline.length ? `It covers: ${outline.join(", ")}.` : ""]
        .filter(Boolean)
        .join(" "),
    };
  });

  engine.registerMethod("Knowledge", "learningTargets", (knowledge) => boldParts(knowledge.lead));

  engine.registerMethod("Flashcard", "quizItem", (card) => ({
    question: card.section("Question") ?? "",
    answer: card.section("Expected answer") ?? "",
  }));

  /** The common hierarchy: a source is filed in its category, else at the root of the wiki. */
  engine.registerMethod("Source", "filedIn", (source): MarkdownObject | undefined => {
    const category = source.resolve("category");
    if (category && !Array.isArray(category) && category.is("Category")) return category;
    return source.ancestors()[0]?.childrenOf("Category")[0];
  });
}
