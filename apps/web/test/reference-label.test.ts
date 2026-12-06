// B-27, SYS-07: редакторская подсказка справочника не выводится как данные.
import { describe, expect, it } from "vitest";

import { withoutEditorHint } from "@/lib/reference-label";

describe("withoutEditorHint (B-27)", () => {
  it("drops the editor hint in three languages and keeps real labels", () => {
    expect(withoutEditorHint("Другой (укажите название)")).toBe("Другой");
    expect(withoutEditorHint("Басқа (атауын көрсетіңіз)")).toBe("Басқа");
    expect(withoutEditorHint("Other (enter the name)")).toBe("Other");
    expect(withoutEditorHint("ISO 9001")).toBe("ISO 9001");
    expect(withoutEditorHint("Сталь (нержавеющая)")).toBe("Сталь (нержавеющая)");
  });
});
