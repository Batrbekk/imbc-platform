import { writeFileSync } from "node:fs";
/** Vitest's JSON success omits unhandled errors; this separate receipt cannot hide them. */
export default class NativeErrorsReporter {
  onTestRunEnd(_modules, errors = []) {
    const path = process.env.IMBC_NATIVE_ERRORS_FILE;
    if (!path) throw new Error("Owned native unhandled-error receipt required");
    writeFileSync(
      path,
      JSON.stringify(
        {
          count: errors.length,
          errors: errors.map((e) => ({
            name: e.name,
            type: e.type,
            message: e.message,
          })),
        },
        null,
        2,
      ),
      { flag: "wx", mode: 0o600 },
    );
  }
}
