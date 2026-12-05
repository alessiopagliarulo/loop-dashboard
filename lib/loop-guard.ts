/**
 * Who may steer a loop agent, in the one canonical form the template workflows use.
 *
 * Comment- and issue-triggered agents (claude-mention.yml) gate their job `if:` on
 * the GitHub `author_association` of whoever wrote the text, via `associationGuard`.
 * Label-triggered agents (claude-builder.yml, claude-redraft.yml) cannot: a labeled
 * event carries no association for the person who added the label, so they run an
 * `authorize` job that asks the API for the sender's repo permission instead.
 * tests/lib/loop-guard.test.ts pins every template workflow to these rules.
 */

/** The associations allowed to trigger an agent that holds write access. */
export const MAINTAINER_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"] as const;

/** The `if:` fragment that admits only maintainer associations at `field`. */
export function associationGuard(field: string): string {
  return `(${MAINTAINER_ASSOCIATIONS.map((a) => `${field} == '${a}'`).join(" || ")})`;
}

type Value = string | boolean | null | undefined;

/**
 * A minimal GitHub Actions expression evaluator, so tests exercise the real `if:`
 * guards rather than a copy. Supports string literals, dotted context paths, `==`,
 * `!=`, `!`, `&&`, `||`, parentheses, `startsWith` / `contains` (case-insensitive, as
 * on GitHub) and `cancelled()` (always false here). Anything else throws, so a guard
 * that outgrows this fails loudly.
 */
export function evaluateIf(expr: string, ctx: Record<string, unknown>): Value {
  const tokens = expr.match(/'(?:[^']|'')*'|&&|\|\||==|!=|[()!,]|[A-Za-z_][\w.-]*/g) ?? [];
  if (tokens.join("").replace(/\s/g, "") !== expr.replace(/\s/g, "")) throw new Error(`unsupported expression: ${expr}`);
  let i = 0;
  const peek = () => tokens[i];
  const take = (t?: string) => {
    if (t && tokens[i] !== t) throw new Error(`expected ${t} at ${tokens[i]}`);
    return tokens[i++];
  };
  const truthy = (v: Value) => v !== "" && v !== false && v != null;
  const lower = (v: Value) => String(v ?? "").toLowerCase();

  const primary = (): Value => {
    const t = take();
    if (t === "(") {
      const v = or();
      take(")");
      return v;
    }
    if (t === "!") return !truthy(primary());
    if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (peek() === "(") {
      take("(");
      const args: Value[] = [];
      while (peek() !== ")") {
        if (args.length) take(",");
        args.push(or());
      }
      take(")");
      if (t === "cancelled" && args.length === 0) return false;
      if (t === "startsWith") return lower(args[0]).startsWith(lower(args[1]));
      if (t === "contains") return lower(args[0]).includes(lower(args[1]));
      throw new Error(`unsupported function ${t}`);
    }
    return t.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], ctx) as Value;
  };
  const cmp = (): Value => {
    let v = primary();
    while (peek() === "==" || peek() === "!=") {
      const op = take();
      const r = primary();
      v = op === "==" ? lower(v) === lower(r) : lower(v) !== lower(r);
    }
    return v;
  };
  const and = (): Value => {
    let v = cmp();
    while (peek() === "&&") {
      take();
      const r = cmp();
      v = truthy(v) ? r : v;
    }
    return v;
  };
  const or = (): Value => {
    let v = and();
    while (peek() === "||") {
      take();
      const r = and();
      v = truthy(v) ? v : r;
    }
    return v;
  };
  const v = or();
  if (i !== tokens.length) throw new Error(`trailing tokens in ${expr}`);
  return v;
}
