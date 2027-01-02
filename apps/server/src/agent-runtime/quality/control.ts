export const qualityControl = { exporting: true, evaluating: true, draining: false };
export function stopQuality() {
  qualityControl.exporting = false;
  qualityControl.evaluating = false;
  qualityControl.draining = true;
}
