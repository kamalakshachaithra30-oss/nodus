import { describe, expect, it } from "vitest";
import { inspectBrowserCapabilities } from "./index";

describe("web transport capability foundation", () => {
  it("reports honest non-support for native nearby and background mesh in browsers", () => {
    const snap = inspectBrowserCapabilities(true);
    expect(snap.supportsNativeNearby).toBe(false);
    expect(snap.supportsBackgroundMesh).toBe(false);
    const native = snap.transports.find((t) => t.kind === "nearby_native");
    const mesh = snap.transports.find((t) => t.kind === "mesh_relay");
    expect(native?.available).toBe(false);
    expect(mesh?.available).toBe(false);
  });
});
