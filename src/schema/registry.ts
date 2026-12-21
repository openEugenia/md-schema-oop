/**
 * The registry of resolved types: namespaces (`alias:Type`), inheritance (`extends`), mixins
 * (`implements`), and the merge of their properties along the method resolution order.
 *
 * Merge order: the type's own declarations win over its parent chain, which wins over its
 * interfaces. Lists of constraints (required fields, required headings, link rules, rules)
 * accumulate; `children` is replaced by the most specific declaration.
 */
import type {
  ChildSlot,
  Diagnostic,
  FieldSpec,
  Layout,
  Level,
  LinkRule,
  MethodDef,
  RuleDef,
  SchemaModule,
  TypeDef,
} from "../types.ts";

/** A field contract with the type that declared it. `to` holds resolved type ids. */
export interface ResolvedField extends FieldSpec {
  origin: string;
}

export interface ResolvedSlot {
  pattern: string;
  types: ResolvedType[];
  /** Concrete types accepted at this position, in declaration order. */
  candidates: ResolvedType[];
  default?: ResolvedType;
  minItems?: number;
  maxItems?: number;
  description?: string;
  origin: string;
}

export interface ResolvedLinkRule {
  targetTypes?: ResolvedType[];
  forbidSelfLink: boolean;
  level: Level;
  message?: string;
  origin: string;
}

export type ResolvedRule = RuleDef & { origin: string };

export interface ResolvedMethod extends MethodDef {
  name: string;
  /** Type that declared the method. */
  origin: string;
}

export interface ResolvedHeading {
  heading: string;
  aliases: readonly string[];
  origin: string;
}

export interface ResolvedType {
  /** `<module uri>#<Name>`: unique across modules. */
  id: string;
  name: string;
  /** `Name` for the types of the root module, `<module name>:Name` for imported ones. */
  label: string;
  module: SchemaModule;
  def: TypeDef;
  isInterface: boolean;
  isAbstract: boolean;
  isConcrete: boolean;
  parent?: ResolvedType;
  interfaces: ResolvedType[];
  /** Method resolution order: the type, its parent chain, then its interfaces (no duplicates). */
  ancestry: ResolvedType[];
  discriminator: readonly string[];
  layout: Layout;
  index: "required" | "optional";
  frontmatter: {
    fields: Record<string, ResolvedField>;
    required: { name: string; origin: string }[];
    recommended: { name: string; origin: string }[];
    additional: boolean;
  };
  content: {
    lead?: { required: boolean; level?: Level; message?: string; origin: string };
    headings: {
      required: ResolvedHeading[];
      depth: number;
      pattern?: string;
      level?: Level;
      origin?: string;
    };
  };
  children: ResolvedSlot[];
  links: ResolvedLinkRule[];
  rules: ResolvedRule[];
  methods: Record<string, ResolvedMethod>;
}

export class SchemaRegistry {
  readonly types: ResolvedType[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly rootModule: SchemaModule;
  private readonly byId = new Map<string, ResolvedType>();
  private readonly modules = new Map<string, SchemaModule>();

  private readonly importsOf: ReadonlyMap<string, ReadonlyMap<string, string>>;

  /**
   * @param modules every module of the import graph
   * @param importsOf for each module URI, its aliases → imported module URIs
   */
  constructor(
    modules: readonly SchemaModule[],
    importsOf: ReadonlyMap<string, ReadonlyMap<string, string>>,
    rootUri: string,
  ) {
    this.importsOf = importsOf;
    for (const m of modules) this.modules.set(m.uri, m);
    const root = this.modules.get(rootUri);
    if (!root) throw new Error(`Root module not found: ${rootUri}`);
    this.rootModule = root;
    this.build();
  }

  get(id: string): ResolvedType | undefined {
    return this.byId.get(id);
  }

  module(uri: string): SchemaModule | undefined {
    return this.modules.get(uri);
  }

  /** Type named `ref` as seen from a module: `Name` (local, then imports) or `alias:Name`. */
  lookup(fromUri: string, ref: string, where?: string): ResolvedType | undefined {
    const from = this.modules.get(fromUri);
    if (!from) return undefined;
    const fail = (code: string, message: string): undefined => {
      if (where) {
        this.diagnostics.push({
          level: "error",
          code,
          message: `${where}: ${message}`,
          path: fromUri,
        });
      }
      return undefined;
    };
    const colon = ref.indexOf(":");
    if (colon >= 0) {
      const alias = ref.slice(0, colon);
      const name = ref.slice(colon + 1);
      const target = this.importsOf.get(fromUri)?.get(alias);
      if (!target) return fail("UNKNOWN_NAMESPACE", `unknown namespace "${alias}" in "${ref}".`);
      const type = this.byId.get(`${target}#${name}`);
      return (
        type ?? fail("UNKNOWN_SCHEMA_TYPE", `the module "${alias}" defines no type "${name}".`)
      );
    }
    const local = this.byId.get(`${fromUri}#${ref}`);
    if (local) return local;
    const found = [...(this.importsOf.get(fromUri)?.values() ?? [])]
      .map((uri) => this.byId.get(`${uri}#${ref}`))
      .filter((t): t is ResolvedType => t !== undefined);
    const unique = [...new Map(found.map((t) => [t.id, t])).values()];
    if (unique.length === 1) return unique[0];
    if (unique.length > 1) {
      return fail(
        "AMBIGUOUS_TYPE",
        `"${ref}" is defined by several imported modules (${unique.map((t) => t.label).join(", ")}): qualify it with its namespace.`,
      );
    }
    return fail("UNKNOWN_SCHEMA_TYPE", `unknown type "${ref}".`);
  }

  /** Type by label (`Name`, `module:Name`), id, or name as seen from the root module. */
  find(ref: string): ResolvedType | undefined {
    return (
      this.byId.get(ref) ??
      this.types.find((t) => t.label === ref) ??
      this.lookup(this.rootModule.uri, ref) ??
      this.types.find((t) => t.name === ref)
    );
  }

  /** True if `type` is `ancestor` or inherits from it (through `extends` or `implements`). */
  isSubtype(type: ResolvedType, ancestor: ResolvedType): boolean {
    return type.ancestry.includes(ancestor);
  }

  /** Concrete types that are `type` or inherit from it. */
  concreteSubtypes(type: ResolvedType): ResolvedType[] {
    return this.types.filter((t) => t.isConcrete && this.isSubtype(t, type));
  }

  /** Concrete types selected by a discriminator value. */
  byDiscriminator(value: string): ResolvedType[] {
    return this.types.filter((t) => t.isConcrete && t.discriminator.includes(value));
  }

  // -------------------------------------------------------------------------

  private build(): void {
    for (const module of this.modules.values()) {
      for (const def of Object.values(module.types)) {
        const id = `${module.uri}#${def.name}`;
        const type: ResolvedType = {
          id,
          name: def.name,
          label: module.uri === this.rootModule.uri ? def.name : `${module.name}:${def.name}`,
          module,
          def,
          isInterface: def.interface,
          isAbstract: def.abstract,
          isConcrete: !def.interface && !def.abstract,
          interfaces: [],
          ancestry: [],
          discriminator: def.discriminator,
          layout: "any",
          index: "required",
          frontmatter: { fields: {}, required: [], recommended: [], additional: true },
          content: { headings: { required: [], depth: 2 } },
          children: [],
          links: [],
          rules: [],
          methods: {},
        };
        this.types.push(type);
        this.byId.set(id, type);
      }
    }
    // 1. Inheritance links.
    for (const type of this.types) {
      const where = `types.${type.name}`;
      if (type.def.extends) {
        const parent = this.lookup(type.module.uri, type.def.extends, `${where}.extends`);
        if (parent?.isInterface && !type.isInterface) {
          this.error(
            type,
            "EXTENDS_INTERFACE",
            `"${type.label}" extends the interface "${parent.label}": use "implements".`,
          );
        } else if (parent && !parent.isInterface && type.isInterface) {
          this.error(
            type,
            "INTERFACE_EXTENDS_TYPE",
            `the interface "${type.label}" can only extend an interface.`,
          );
        } else if (parent) type.parent = parent;
      }
      for (const ref of type.def.implements) {
        const iface = this.lookup(type.module.uri, ref, `${where}.implements`);
        if (!iface) continue;
        if (!iface.isInterface) {
          this.error(
            type,
            "IMPLEMENTS_NON_INTERFACE",
            `"${type.label}" implements "${iface.label}", which is not an interface: use "extends".`,
          );
          continue;
        }
        type.interfaces.push(iface);
      }
    }
    // 2. Cycles of inheritance.
    for (const type of this.types) {
      const seen = new Set<ResolvedType>();
      const stack: ResolvedType[] = [];
      const visit = (t: ResolvedType): boolean => {
        if (stack.includes(t)) return true;
        if (seen.has(t)) return false;
        seen.add(t);
        stack.push(t);
        const cyclic = [...(t.parent ? [t.parent] : []), ...t.interfaces].some(visit);
        stack.pop();
        return cyclic;
      };
      if (visit(type)) {
        this.error(type, "INHERITANCE_CYCLE", `the inheritance of "${type.label}" is cyclic.`);
        type.parent = undefined;
        type.interfaces = [];
      }
    }
    // 3. Method resolution order.
    const mro = (t: ResolvedType): ResolvedType[] => {
      if (t.ancestry.length > 0) return t.ancestry;
      const chain = [t, ...(t.parent ? mro(t.parent) : []), ...t.interfaces.flatMap(mro)];
      t.ancestry = [...new Set(chain)];
      return t.ancestry;
    };
    for (const type of this.types) mro(type);
    // 4. Own declarations, resolved in the namespace of their module; then the merge.
    const own = new Map(this.types.map((t) => [t, this.ownProperties(t)]));
    for (const type of this.types) this.merge(type, own);
    // 5. Consistency of the merged types.
    for (const type of this.types) this.check(type);
  }

  private error(type: ResolvedType, code: string, message: string): void {
    this.diagnostics.push({
      level: "error",
      code,
      message,
      path: type.module.uri,
      type: type.label,
    });
  }

  private resolveField(
    module: SchemaModule,
    spec: FieldSpec,
    where: string,
    origin: string,
  ): ResolvedField {
    const out: ResolvedField = { ...spec, origin };
    if (spec.to) {
      out.to = spec.to
        .map((ref) => this.lookup(module.uri, ref, `${where}.to`)?.id)
        .filter((id): id is string => id !== undefined);
    }
    if (spec.items) out.items = this.resolveField(module, spec.items, `${where}.items`, origin);
    if (spec.values) out.values = this.resolveField(module, spec.values, `${where}.values`, origin);
    if (spec.fields) {
      out.fields = Object.fromEntries(
        Object.entries(spec.fields).map(([k, f]) => [
          k,
          this.resolveField(module, f, `${where}.fields.${k}`, origin),
        ]),
      );
    }
    return out;
  }

  private ownProperties(type: ResolvedType) {
    const { def, module, label } = type;
    const where = `types.${def.name}`;
    const fields = Object.fromEntries(
      Object.entries(def.frontmatter?.fields ?? {}).map(([k, f]) => [
        k,
        this.resolveField(module, f, `${where}.frontmatter.fields.${k}`, label),
      ]),
    );
    const children = def.children?.map((slot: ChildSlot, i): ResolvedSlot => {
      const w = `${where}.children[${i}]`;
      const types = slot.types
        .map((ref) => this.lookup(module.uri, ref, w))
        .filter((t): t is ResolvedType => t !== undefined);
      const resolved: ResolvedSlot = {
        pattern: slot.pattern,
        types,
        candidates: [],
        origin: label,
      };
      if (slot.default) {
        const d = this.lookup(module.uri, slot.default, `${w}.default`);
        if (d) resolved.default = d;
      }
      if (slot.minItems !== undefined) resolved.minItems = slot.minItems;
      if (slot.maxItems !== undefined) resolved.maxItems = slot.maxItems;
      if (slot.description) resolved.description = slot.description;
      return resolved;
    });
    const links = (def.links ?? []).map((rule: LinkRule, i): ResolvedLinkRule => {
      const out: ResolvedLinkRule = {
        forbidSelfLink: rule.forbidSelfLink ?? false,
        level: rule.level ?? "error",
        origin: label,
      };
      if (rule.targetTypes) {
        out.targetTypes = rule.targetTypes
          .map((ref) => this.lookup(module.uri, ref, `${where}.links[${i}]`))
          .filter((t): t is ResolvedType => t !== undefined);
      }
      if (rule.message) out.message = rule.message;
      return out;
    });
    return { fields, children, links };
  }

  private merge(
    type: ResolvedType,
    own: Map<ResolvedType, ReturnType<SchemaRegistry["ownProperties"]>>,
  ): void {
    const fm = type.frontmatter;
    const headings = type.content.headings;
    for (const t of [...type.ancestry].reverse()) {
      const { def, label } = t;
      const props = own.get(t)!;
      if (def.layout) type.layout = def.layout;
      if (def.index) type.index = def.index;
      Object.assign(fm.fields, props.fields);
      for (const name of def.frontmatter?.required ?? []) {
        if (!fm.required.some((r) => r.name === name)) fm.required.push({ name, origin: label });
      }
      for (const name of def.frontmatter?.recommended ?? []) {
        if (!fm.recommended.some((r) => r.name === name))
          fm.recommended.push({ name, origin: label });
      }
      if (def.frontmatter?.additional !== undefined) fm.additional = def.frontmatter.additional;
      if (def.content?.lead) type.content.lead = { ...def.content.lead, origin: label };
      const h = def.content?.headings;
      if (h) {
        for (const heading of h.required) {
          const existing = headings.required.find((r) => r.heading === heading);
          if (!existing) {
            headings.required.push({ heading, aliases: h.aliases[heading] ?? [], origin: label });
          }
        }
        for (const [heading, aliases] of Object.entries(h.aliases)) {
          const existing = headings.required.find((r) => r.heading === heading);
          if (existing) existing.aliases = [...new Set([...existing.aliases, ...aliases])];
        }
        headings.depth = h.depth;
        if (h.pattern) headings.pattern = h.pattern;
        if (h.level) headings.level = h.level;
        headings.origin = label;
      }
      if (props.children) type.children = props.children;
      type.links.push(...props.links);
      type.rules.push(...(def.rules ?? []).map((r) => ({ ...r, origin: label })));
      for (const [name, method] of Object.entries(def.methods ?? {})) {
        type.methods[name] = { ...method, name, origin: label };
      }
    }
  }

  private check(type: ResolvedType): void {
    for (const slot of type.children) {
      slot.candidates = [...new Set(slot.types.flatMap((t) => this.concreteSubtypes(t)))];
      if (slot.types.length > 0 && slot.candidates.length === 0) {
        this.error(
          type,
          "SLOT_WITHOUT_CONCRETE_TYPE",
          `the children "${slot.pattern}" of "${type.label}" accept no concrete type.`,
        );
      }
      if (slot.default && !slot.candidates.includes(slot.default)) {
        this.error(
          type,
          "INVALID_SLOT_DEFAULT",
          `the default type "${slot.default.label}" of the children "${slot.pattern}" of "${type.label}" is not accepted there.`,
        );
      }
    }
    for (const [name, method] of Object.entries(type.methods)) {
      if (method.fallback && !type.methods[method.fallback]) {
        this.error(
          type,
          "UNKNOWN_FALLBACK",
          `the fallback "${method.fallback}" of "${type.label}.${name}" is not a method of the type.`,
        );
      }
      if (method.fallback === name) {
        this.error(type, "UNKNOWN_FALLBACK", `"${type.label}.${name}" cannot be its own fallback.`);
      }
    }
    if (type.def.rules?.length) {
      for (const rule of type.def.rules) {
        if (!type.frontmatter.fields[rule.field]) {
          this.diagnostics.push({
            level: "warning",
            code: "RULE_UNKNOWN_FIELD",
            message: `the rule "${rule.rule}" of "${type.label}" reads "${rule.field}", which the type does not declare.`,
            path: type.module.uri,
            type: type.label,
          });
        }
      }
    }
  }
}
