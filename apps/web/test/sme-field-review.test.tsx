import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { catalogDownloadContext } from "@imbc/contracts";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
const id = (n: number) => "70000000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = {
  id: id(1),
  organizationId: id(2),
  role: "expert" as const,
  organizationType: "imbc" as const,
  locale: "en" as const,
  fullName: "Assigned expert",
  email: "case@field.local",
};
const profileId = id(3),
  request = id(4),
  site = { revisionId: id(6), siteId: id(5), address: "North workshop", city: null };
const me = { user: actor, gates: { mfa: true, responsibility: true }, homePath: "/imbc/overview" };
const route = "/reviews/site-inspection/" + profileId + "/" + request,
  field = "/api/v1/profiles/" + profileId + "/site-surveys/requests/" + request + "/field";
const task = {
  id: request,
  profileId,
  kind: "site_inspection",
  company: "Factory Z",
  bin: null,
  createdAt: "2026-11-01T12:00:00Z",
  owner: { id: actor.id, name: actor.fullName },
  status: "in_progress",
  revision: "1",
  threadId: null,
  productId: null,
  closedAt: null,
};
function setup() {
  const posts: { body: object; key: string | null; scope: string | null }[] = [];
  const result = {
    id: id(8),
    profileId,
    organizationId: id(9),
    visitStartedOn: "2026-11-23",
    visitEndedOn: null,
    expiresOn: null,
    comment: null,
    result: "no",
    report: null,
    reportFileId: null,
    reportFileVersionId: null,
    reportFileVersionNumber: null,
    needsReconciliation: false,
    source: "expert",
    recordedBy: actor.id,
    recordedByName: actor.fullName,
    recordedAt: "2026-11-23T12:00:00.000000Z",
    updatedAt: "2026-11-23T12:00:00.000000Z",
  };
  stubApi({
    "GET /api/auth/me": { body: me },
    ["GET /api/v1/sme/tasks/site_inspection/" + request]: () =>
      Response.json({
        task: posts.length ? { ...task, status: "completed", closedAt: "2026-11-23T12:00:00Z", revision: "2" } : task,
        history: [],
        surveyResults: [],
      }),
    ["GET " + field]: () =>
      Response.json({
        profileId,
        requestId: request,
        sites: [site],
        requestedSite: site,
        resultSite: posts.length ? site : null,
        result: posts.length ? result : null,
      }),
    ["POST " + field]: (_u, init) => {
      const h = new Headers(init?.headers);
      posts.push({
        body: JSON.parse(String(init?.body)),
        scope: h.get("x-imbc-catalog-context"),
        key: h.get("idempotency-key"),
      });
      return Response.json(result, { status: 201 });
    },
  });
  return posts;
}
describe("SME field inspection", () => {
  it("saves a negative visit without a report using the pinned site, task revision and current account", async () => {
    const posts = setup();
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText("North workshop");
    const submit = screen.getByRole("button", { name: en.smeField.save });
    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", en.smeField.invalid);
    expect(posts).toEqual([]);
    await user.type(screen.getByLabelText("Visit date"), "2026-11-23");
    await user.click(screen.getByRole("button", { name: en.smeField.outcome }));
    await user.click(await screen.findByRole("option", { name: en.smeField.negative }));
    await user.click(submit);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.scope).toBe(catalogDownloadContext(actor));
    expect(posts[0]?.key).toMatch(/^[\da-f-]{36}$/);
    expect(posts[0]?.body).toMatchObject({
      site: { siteId: site.siteId, revisionId: site.revisionId },
      expectedRevision: "1",
      reportFileId: null,
      result: "no",
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: en.smeField.save })).toBeNull());
  });
  it("shows the assigned site on a phone without a decision or upload", async () => {
    mockSmallScreen(true);
    const posts = setup();
    renderRoute(route, { locale: "en" });
    await screen.findByText("North workshop");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(document.querySelector("input[type=file]")).toBeNull();
    expect(screen.queryByRole("button", { name: en.smeField.save })).toBeNull();
    expect(posts).toEqual([]);
  });
  it('records a planned visit for the explicitly chosen second site and returns to this company history without an invented request',async()=>{
    const path='/api/v1/profiles/'+profileId+'/site-surveys/planned',second={...site,siteId:id(12),address:'Second real site'};
    const posted:Record<string,unknown>[]=[];stubApi({
      'GET /api/auth/me':{body:me},
      ['GET '+path]:{body:{profileId,companyName:'Synthetic works',bin:null,sites:[site,second]}},
      ['POST '+path]:(_u,init)=>{posted.push(JSON.parse(String(init?.body)));return Response.json({id:id(50),profileId,organizationId:id(6),visitStartedOn:'2026-11-23',visitEndedOn:null,expiresOn:null,comment:null,result:'no',report:null,reportFileId:null,reportFileVersionId:null,reportFileVersionNumber:null,needsReconciliation:false,source:'expert',recordedBy:actor.id,recordedByName:actor.fullName,recordedAt:'2026-11-23T00:00:00.000000Z',updatedAt:'2026-11-23T00:00:00.000000Z'},{status:201})},
    });
    const {user,router}=renderRoute('/imbc/profiles/'+profileId+'/inspections/new',{locale:'en'});
    await screen.findByText('Synthetic works');expect(document.querySelector('.field-review-request')).toBeNull();
    await user.click(screen.getByRole('button',{name:en.smeField.site}));await user.click(await screen.findByRole('option',{name:second.address}));
    await user.type(screen.getByLabelText('Visit date'),'2026-11-23');await user.click(screen.getByRole('button',{name:en.smeField.outcome}));await user.click(await screen.findByRole('option',{name:en.smeField.negative}));
    await user.click(screen.getByRole('button',{name:en.smeField.save}));
    await waitFor(()=>expect(posted).toHaveLength(1));expect(posted[0]).toMatchObject({site:{siteId:second.siteId,revisionId:second.revisionId}});
    expect(posted[0]).not.toHaveProperty('expectedRevision');expect(posted[0]).not.toHaveProperty('requestId');
    await waitFor(()=>expect(router.state.location.pathname+router.state.location.search).toBe('/companies/'+profileId+'?tab=history'));
  });
  it('opens a direct mobile planned inspection only for reading, without a site mutation', async()=>{
    mockSmallScreen(true);stubApi({'GET /api/auth/me':{body:me},['GET /api/v1/profiles/'+profileId+'/site-surveys/planned']:{body:{profileId,companyName:'Synthetic works',bin:null,sites:[site]}}});
    renderRoute('/imbc/profiles/'+profileId+'/inspections/new',{locale:'en'});await screen.findByText('Synthetic works');
    expect(screen.queryByRole('button',{name:en.smeField.save})).toBeNull();expect(document.querySelector('input[type=file]')).toBeNull();
  });
});
