// A test reporter for GitHub Actions: each failing test becomes an error annotation (its name, the assertion's message
// and the line in the test file). Annotations show on the run's summary page and can be read through GitHub's public
// API without signing in, unlike the log. Used by .github/workflows/ci.yml next to the usual spec output.
import path from "node:path";

const data = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const prop = (s) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

export default async function* annotate(source) {
  for await (const e of source) {
    if (e.type !== "test:fail" || e.data.details?.type === "suite") continue;
    const err = e.data.details?.error;
    // A failed test wraps what was thrown (an assertion, a timeout) as its cause.
    const why = err?.cause?.message || err?.message || "failed";
    const file = e.data.file ? path.relative(process.cwd(), e.data.file).replace(/\\/g, "/") : "";
    const where = file ? `file=${prop(file)}${e.data.line ? `,line=${e.data.line}` : ""},` : "";
    yield `::error ${where}title=${prop(`e2e: ${e.data.name}`.slice(0, 200))}::${data(String(why).slice(0, 2000))}\n`;
  }
}
