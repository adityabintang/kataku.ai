/// <reference types="bun-types" />
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RunActivity } from "./run";
import { buildRunView } from "./run-view";

test("uncertain patches show review steps even when a stale resume flag is present", () => {
  function render(patchReviewRequired: boolean) {
    const run = { id: "patch", status: "paused", canResume: true, patchReviewRequired };
    return renderToStaticMarkup(
      <RunActivity run={run} view={buildRunView(run, [])} busy={false} onResume={() => {}} />,
    );
  }
  expect(render(true)).toContain("Periksa perubahan file");
  expect(render(true)).not.toContain("Lanjutkan pekerjaan");
  expect(render(false)).toContain("Lanjutkan pekerjaan");
});
