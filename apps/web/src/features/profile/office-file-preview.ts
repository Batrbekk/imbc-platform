import { unzipSync } from "fflate";

const XML_BUDGET = 4 * 1024 * 1024,
  TOTAL_BUDGET = 8 * 1024 * 1024;
const word = "word/document.xml",
  book = "xl/workbook.xml",
  rels = "xl/_rels/workbook.xml.rels",
  shared = "xl/sharedStrings.xml";
const xml = (bytes: Uint8Array | undefined) => {
  if (!bytes) throw new Error("Missing document part");
  const data = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(data)) throw new Error("Unsupported document");
  const doc = new DOMParser().parseFromString(data, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Invalid document");
  return doc;
};
const nodes = (parent: Element | Document, name: string) => Array.from(parent.getElementsByTagNameNS("*", name));
const words = (element: Element) =>
  nodes(element, "t")
    .map((n) => n.textContent ?? "")
    .join("");
export type OfficePart = { heading: string; lines: string[] };
export function officePreview(data: Uint8Array, format: "docx" | "xlsx"): OfficePart[] {
  let budget = 0;
  const unpack = unzipSync(data, {
    filter: (entry) => {
      const keep =
        format === "docx"
          ? entry.name === word
          : entry.name === book ||
            entry.name === rels ||
            entry.name === shared ||
            /^xl\/worksheets\/sheet[1-9]\d?\.xml$/.test(entry.name);
      if (!keep) return false;
      budget += entry.originalSize;
      if (entry.originalSize > XML_BUDGET || budget > TOTAL_BUDGET) throw new Error("Document too complex");
      return true;
    },
  });
  if (format === "docx")
    return [
      {
        heading: "",
        lines: nodes(xml(unpack[word]), "p")
          .slice(0, 140)
          .map((p) => words(p).slice(0, 600))
          .filter(Boolean),
      },
    ];
  const lookup = unpack[shared] ? nodes(xml(unpack[shared]), "si").map(words) : [];
  const targets = new Map(
    nodes(xml(unpack[rels]), "Relationship")
      .filter((node) => node.getAttribute("TargetMode") !== "External")
      .map((node) => [node.getAttribute("Id"), node.getAttribute("Target")]),
  );
  return nodes(xml(unpack[book]), "sheet")
    .slice(0, 8)
    .flatMap((sheet) => {
      const target = targets.get(
        sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id"),
      );
      if (!target) return [];
      const name = target.startsWith("/xl/") ? target.slice(1) : "xl/" + target;
      if (!/^xl\/worksheets\/sheet[1-9]\d?\.xml$/.test(name) || !unpack[name]) return [];
      return [
        {
          heading: sheet.getAttribute("name") ?? "",
          lines: nodes(xml(unpack[name]), "row")
            .slice(0, 50)
            .map((row) => {
              const cells: string[] = [];
              for (const cell of nodes(row, "c").slice(0, 40)) {
                const column = cell.getAttribute("r")?.match(/^([A-Z]+)[1-9]\d*$/)?.[1];
                const position = column
                  ? [...column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
                  : cells.length;
                if (position >= 40) continue;
                const v = nodes(cell, "v")[0]?.textContent ?? "",
                  type = cell.getAttribute("t");
                cells[position] = (
                  type === "s" ? (lookup[Number(v)] ?? "") : type === "inlineStr" ? words(cell) : v
                ).slice(0, 120);
              }
              return cells.join("\t").slice(0, 2000);
            })
            .filter(Boolean),
        },
      ];
    });
}
