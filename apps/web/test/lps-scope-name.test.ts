import { expect, it } from "vitest";
import { projectScopeName } from "@/features/lps/scope-name";

it("QA-08: use an exact project dictionary match, but never replace a detailed or ambiguous source value", () => {
  const base = {scopeDescription:"Test pump",commodityTypes:[{names:{ru:"Тестовый насос",kk:"Сынақ сорғысы",en:"Test pump"}}]};
  expect(projectScopeName(base,"kk")).toBe("Сынақ сорғысы");
  expect(projectScopeName({...base,scopeDescription:"Test pump with modifications"},"ru")).toBe("Test pump with modifications");
  expect(projectScopeName({...base,commodityTypes:[...base.commodityTypes,{names:{en:"Test pump",ru:"Другая модель",kk:null}}]},"ru")).toBe("Test pump");
  expect(projectScopeName({scopeDescription:"  Control  Valves "},"ru")).toBe("Регулирующие клапаны");
  expect(projectScopeName({scopeDescription:"HVAC"},"en")).toBe("HVAC");
});
