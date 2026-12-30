// node:test reporter for scripts/run-suite.mjs: one JSON line per start/pass/fail event, one "late" line per error raised after its
// test had ended (node reports that only as a diagnostic and exit code 1), and a final "end" line so that a cut-off report is told
// apart from a complete one. JSON.stringify drops the fields that are undefined, so `skip` and `todo` are present exactly when the
// test was skipped or marked todo.
const LATE = /generated asynchronous activity after the test ended\. This activity created the error/;

export default async function* suiteReporter(source) {
  for await (const { type, data } of source) {
    if (type === "test:diagnostic" && LATE.test(data.message)) yield `${JSON.stringify({ type: "late", message: data.message })}\n`;
    if (type !== "test:start" && type !== "test:pass" && type !== "test:fail") continue;
    yield `${JSON.stringify({ type: type.slice(5), name: data.name, nesting: data.nesting, skip: data.skip, todo: data.todo,
      failureType: data.details?.error?.failureType })}\n`;
  }
  yield `${JSON.stringify({ type: "end" })}\n`;
}
