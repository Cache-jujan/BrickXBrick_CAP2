const test = require("node:test");
const assert = require("node:assert/strict");
const { projectChangeEvents, statusChangeEvent, managerChangeEvent, dayOf } = require("../src/lib/projectAudit");

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PM_OLD = "22222222-2222-4222-8222-222222222222";
const PM_NEW = "33333333-3333-4333-8333-333333333333";
const actor = { id: "44444444-4444-4444-8444-444444444444", role: "General Manager" };

const existing = {
  projectid: PROJECT_ID, name: "Tibon Residence", description: "Two storey", clientname: "Janice Tibon",
  projecttype: "Residential Building", startdate: new Date(2026, 10, 23), constructionstartdate: new Date(2026, 11, 7),
  enddate: new Date(2027, 4, 31), municipality: "Consolacion", province: "Cebu", siteaddress: "Sitio Bagacay",
  budget: "1165361.96", projectmanagerid: PM_OLD, status: "Draft",
};
const same = {
  name: "Tibon Residence", description: "Two storey", clientName: "Janice Tibon", projectType: "Residential Building",
  startDate: "2026-11-23", constructionStartDate: "2026-12-07", endDate: "2027-05-31", municipality: "Consolacion",
  province: "Cebu", siteAddress: "Sitio Bagacay", budget: 1165361.96, projectManagerId: PM_OLD,
};

test("saving a project without changing anything records nothing (dates read from the database match typed dates)", () => {
  assert.deepEqual(projectChangeEvents({ existing, next: same, actor }), []);
});

test("every changed detail is one event with the value before and after", () => {
  const events = projectChangeEvents({
    existing, actor,
    next: { ...same, name: "Tibon Two-Storey Residence", description: "Two storey with roof deck", endDate: "2027-06-30", siteAddress: "Sitio Bagacay, Poblacion" },
  });
  assert.deepEqual(events.map((e) => e.field), ["name", "description", "siteAddress", "endDate"].sort((a, b) => ["name", "description", "endDate", "siteAddress"].indexOf(a) - ["name", "description", "endDate", "siteAddress"].indexOf(b)));
  const name = events.find((e) => e.field === "name");
  assert.equal(name.oldValue, "Tibon Residence");
  assert.equal(name.newValue, "Tibon Two-Storey Residence");
  assert.equal(name.action, "project_details_changed");
  assert.equal(name.projectId, PROJECT_ID);
  assert.equal(name.actor, actor);
  const end = events.find((e) => e.field === "endDate");
  assert.equal(end.oldValue, "2027-05-31");
  assert.equal(end.newValue, "2027-06-30");
});

test("the budget keeps its own action and the Project Manager change shows names, not ids", () => {
  const events = projectChangeEvents({
    existing, actor, names: { [PM_OLD]: "Carl Tibon", [PM_NEW]: "Chelsie Maranga" },
    next: { ...same, budget: 1223630.06, projectManagerId: PM_NEW },
  });
  const budget = events.find((e) => e.field === "budget");
  assert.equal(budget.action, "project_budget_changed");
  assert.equal(budget.oldValue, 1165361.96);
  const pm = events.find((e) => e.field === "projectManager");
  assert.equal(pm.oldValue, "Carl Tibon");
  assert.equal(pm.newValue, "Chelsie Maranga");
});

test("a status change keeps the old status, the new one and the reason", () => {
  const e = statusChangeEvent({ existing, to: "Cancelled", actor, reason: "Client withdrew", details: { terminated: false } });
  assert.equal(e.action, "project_status_changed");
  assert.equal(e.field, "status");
  assert.equal(e.oldValue, "Draft");
  assert.equal(e.newValue, "Cancelled");
  assert.equal(e.reason, "Client withdrew");
  assert.equal(e.details.terminated, false);
});

test("a Site Manager swap records both names; clearing records only the old one", () => {
  const swap = managerChangeEvent({ project: existing, role: "Site Manager", oldId: PM_OLD, newId: PM_NEW, actor, names: { [PM_OLD]: "Jan", [PM_NEW]: "Judd" } });
  assert.equal(swap.field, "siteManager");
  assert.equal(swap.oldValue, "Jan");
  assert.equal(swap.newValue, "Judd");
  const clear = managerChangeEvent({ project: existing, role: "Site Manager", oldId: PM_OLD, newId: null, actor, names: { [PM_OLD]: "Jan" } });
  assert.equal(clear.newValue, null);
});

test("dayOf reads database dates and typed dates the same way", () => {
  assert.equal(dayOf(new Date(2027, 0, 5)), "2027-01-05");
  assert.equal(dayOf("2027-01-05"), "2027-01-05");
  assert.equal(dayOf(null), null);
});
