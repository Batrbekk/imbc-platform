import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RecordsPage } from "@/features/imbc-records/page";
import en from "../messages/en.json";
import { fixtures, messages, mount, note, NOTES, ORG, PROFILE, uuid } from "./support/imbc-records";

const page = (items: ReturnType<typeof note>[]) => ({
  body: { profileId: PROFILE, organizationId: ORG, organizationName: "Demo records company", canEdit: true, items, total: items.length, offset: 0, limit: 25 },
});

describe("IMBC records in the portal design (owner remarks 06.12.2026, IMBC-15)", () => {
  it.each(["en", "ru", "kk"] as const)("%s shows fixed import templates in the interface language and keeps free source text as is", async (locale) => {
    const m = messages[locale];
    fixtures("expert", {
      [`GET ${NOTES}`]: page([
        note({ id: uuid(901), body: "Address in source (production purpose not confirmed): Demo street 1, Demo city" }),
        note({ id: uuid(902), kind: "registry_review", body: "Namesake in registry under BIN 000000000001 (Demo namesake LLP) - verify whether same company" }),
        note({ id: uuid(903), body: "Site visit in source: No | " }),
        note({ id: uuid(904), kind: "general", body: "Demo free source remark" }),
        note({ id: uuid(905), kind: "general", source: "expert", body: "Address in source (production purpose not confirmed): typed by an expert" }),
      ]),
    });
    mount(<RecordsPage profileId={PROFILE} />, locale);
    const cards = await screen.findAllByRole("listitem");
    const text = (i: number) => cards[i]!.querySelector(".record-note-text")!.textContent;
    expect(text(0)).toBe(`${m.migration.addressUnconfirmed}: Demo street 1, Demo city`);
    // Stored text is unchanged: the original template stays available as the tooltip.
    expect(cards[0]!.querySelector(".record-note-text")!.getAttribute("title")).toBe(
      "Address in source (production purpose not confirmed): Demo street 1, Demo city",
    );
    expect(text(1)).toBe(m.migration.registryNamesake.replace("{bin}", "000000000001").replace("{name}", "Demo namesake LLP"));
    expect(text(2)).toBe(`${m.migration.siteVisit}: ${m.no}`);
    expect(text(3)).toBe("Demo free source remark");
    expect(within(cards[3]!).getByText(m.fromSource)).toBeTruthy();
    expect(within(cards[0]!).queryByText(m.fromSource)).toBeNull();
    // Only migrated notes are relabelled; an expert's own text is shown exactly as typed.
    expect(text(4)).toBe("Address in source (production purpose not confirmed): typed by an expert");
    expect(within(cards[0]!).getByRole("button", { name: m.history })).toBeTruthy();
    expect(within(cards[0]!).getByRole("button", { name: m.editNote })).toBeTruthy();
    expect(document.body.textContent).not.toContain("MISSING_MESSAGE");
  });

  it("no notes show an empty state with an icon and an add action, no pager; the company pages are one click away", async () => {
    fixtures("expert", { [`GET ${NOTES}`]: page([]) });
    mount(<RecordsPage profileId={PROFILE} />);
    await screen.findByText(messages.en.noNotes);
    const empty = screen.getByText(messages.en.noNotes).closest(".empty-state") as HTMLElement;
    expect(empty.querySelector(".ph")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: messages.en.newNote })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: messages.en.pagination })).toBeNull();
    expect(screen.getByText("Demo records company")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: en.companyWork.nav });
    expect(within(nav).getByRole("link", { name: messages.en.title }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: en.siteSurvey.title }).getAttribute("href")).toBe(`/imbc/profiles/${PROFILE}/site-surveys`);
    expect(screen.getByRole("tablist").querySelectorAll('[role="tab"]')).toHaveLength(3);
  });
});
