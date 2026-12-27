import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  CF_MAX_CONTROLS_PER_REQ,
  CF_REASON_NO_LINKED_CONTROLS,
  customFrameworkErrorText,
  normalizeFrameworkStatus,
  notAssessedReasonText,
  parseCustomFrameworkJson,
  planCustomFrameworkChange,
  validateCustomFrameworkDetail,
  validateCustomFrameworkList,
  type CustomFrameworkDetail,
  type CustomFrameworkListItem,
} from "./custom-frameworks";

const ID = "11111111-1111-4111-8111-111111111111";

const listItem = (over: Partial<CustomFrameworkListItem> = {}): CustomFrameworkListItem => ({
  id: ID,
  name: "Internal baseline",
  version: "2026.1",
  description: "Example baseline for 123456789012.",
  requirements_count: 1,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  ...over,
});

const detail = (over: Partial<CustomFrameworkDetail> = {}): CustomFrameworkDetail => ({
  id: ID,
  name: "Internal baseline",
  version: "2026.1",
  description: "Example baseline.",
  sections: [
    {
      title: "Access",
      description: "",
      requirements: [
        {
          id: "ACC-1",
          title: "Require MFA",
          description: "",
          control_ids: [],
          status: "NOT_ASSESSED",
          not_assessed_reason: CF_REASON_NO_LINKED_CONTROLS,
          controls: [],
        },
      ],
    },
  ],
  summary: {
    requirements_total: 1,
    requirements_passing: 0,
    requirements_failing: 0,
    requirements_drifted: 0,
    requirements_not_assessed: 1,
  },
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  ...over,
});

test("validators accept complete answers and refuse incomplete ones", () => {
  assert.equal(validateCustomFrameworkList({ frameworks: [listItem()] }), null);
  assert.notEqual(validateCustomFrameworkList({}), null);
  assert.notEqual(validateCustomFrameworkList({ frameworks: [{ ...listItem(), requirements_count: "1" }] }), null);
  assert.equal(validateCustomFrameworkDetail(detail()), null);
  assert.notEqual(validateCustomFrameworkDetail({ ...detail(), summary: {} }), null);
});

test("unknown status is never passing and reasons have plain words", () => {
  assert.equal(normalizeFrameworkStatus("PASS"), "PASS");
  assert.equal(normalizeFrameworkStatus("FAIL"), "FAIL");
  assert.equal(normalizeFrameworkStatus("DRIFTED"), "DRIFTED");
  assert.equal(normalizeFrameworkStatus("NOT_ASSESSED"), "NOT_ASSESSED");
  assert.equal(normalizeFrameworkStatus("UNKNOWN_STATE"), "NOT_ASSESSED");
  assert.equal(normalizeFrameworkStatus(undefined), "NOT_ASSESSED");
  assert.match(notAssessedReasonText(CF_REASON_NO_LINKED_CONTROLS), /No controls are linked/);
  assert.match(notAssessedReasonText("NEVER_RUN"), /No result has been recorded/);
  assert.match(notAssessedReasonText("MANUAL"), /check by a person/);
  assert.match(notAssessedReasonText("MUTED"), /muted for your account/);
  assert.match(notAssessedReasonText("UNSUPPORTED"), /did not include a check/);
  assert.match(notAssessedReasonText("CUSTOM_REASON"), /CUSTOM_REASON/);
});

test("parseCustomFrameworkJson validates shape, unknown fields, duplicates, caps and catalogue membership", () => {
  const catalogue = new Set(["TC-IAM-01", "TC-S3-01"]);
  const valid = parseCustomFrameworkJson(
    JSON.stringify({
      name: "  Example  ",
      version: "1.0",
      description: "Desc",
      sections: [
        {
          title: "Identity",
          description: "",
          requirements: [{ id: "ID-1", title: "MFA", description: "", control_ids: [" TC-IAM-01 "] }],
        },
      ],
    }),
    catalogue,
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.name, "Example");
    assert.deepEqual(valid.value.sections[0].requirements[0].control_ids, ["TC-IAM-01"]);
  }

  assert.equal(parseCustomFrameworkJson("not json").ok, false);
  assert.equal(parseCustomFrameworkJson(JSON.stringify({ name: "Ok", extra: true })).ok, false);
  assert.equal(parseCustomFrameworkJson(JSON.stringify({ name: "Ok", sections: [{ title: "S", nope: 1 }] })).ok, false);
  assert.equal(
    parseCustomFrameworkJson(
      JSON.stringify({
        name: "Ok",
        sections: [
          {
            title: "S",
            requirements: [
              { id: "r1", title: "A" },
              { id: "R1", title: "B" },
            ],
          },
        ],
      }),
    ).ok,
    false,
  );
  assert.equal(
    parseCustomFrameworkJson(
      JSON.stringify({
        name: "Ok",
        sections: [{ title: "S", requirements: [{ id: "R1", title: "A", control_ids: ["TC-IAM-01", "TC-IAM-01"] }] }],
      }),
    ).ok,
    false,
  );
  assert.equal(
    parseCustomFrameworkJson(
      JSON.stringify({
        name: "Ok",
        sections: [{ title: "S", requirements: [{ id: "R1", title: "A", control_ids: ["TC-MISSING"] }] }],
      }),
      catalogue,
    ).ok,
    false,
  );
  assert.equal(
    parseCustomFrameworkJson(
      JSON.stringify({
        name: "Ok",
        sections: [
          {
            title: "S",
            requirements: [{ id: "R1", title: "A", control_ids: Array.from({ length: CF_MAX_CONTROLS_PER_REQ + 1 }, (_, i) => `C-${i}`) }],
          },
        ],
      }),
    ).ok,
    false,
  );
  assert.equal(parseCustomFrameworkJson(JSON.stringify({ name: "Bad\0name" })).ok, false);
});

test("planCustomFrameworkChange validates id and keeps only known fields", () => {
  assert.equal(planCustomFrameworkChange("PUT", "not-a-uuid", { name: "A" }).ok, false);
  assert.equal(planCustomFrameworkChange("DELETE", "../x", null).ok, false);
  const ok = planCustomFrameworkChange("POST", "", { name: " My FW ", version: "1", description: "", sections: [] });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(JSON.parse(ok.body!), { name: "My FW", version: "1", description: "", sections: [] });
  }
  assert.equal(planCustomFrameworkChange("POST", "", { name: "My FW", tenant_id: "other" }).ok, false);
});

test("API refusals map to plain words", () => {
  assert.match(customFrameworkErrorText(new ApiError(409, "x", "name_taken")), /already exists/);
  assert.match(customFrameworkErrorText(new ApiError(409, "x", "framework_limit_reached")), /limit of 20/);
  assert.match(customFrameworkErrorText(new ApiError(403, "x", "mfa_required")), /authenticator code/);
  assert.match(customFrameworkErrorText(new ApiError(400, "x", "unknown_control_id")), /not in the catalogue/);
  assert.match(customFrameworkErrorText(new Error("network")), /could not confirm/);
});
