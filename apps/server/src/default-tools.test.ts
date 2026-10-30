import { describe, expect, test } from "bun:test";
import { computerUse, isPrivateAddress, programmaticToolCalling } from "./default-tools";

describe("default tools safety", () => {
  test("classifies private and public addresses", () => {
    expect(isPrivateAddress("127.0.0.1")).toBe(true);
    expect(isPrivateAddress("10.0.0.5")).toBe(true);
    expect(isPrivateAddress("172.16.0.1")).toBe(true);
    expect(isPrivateAddress("192.168.1.1")).toBe(true);
    expect(isPrivateAddress("169.254.1.1")).toBe(true);
    expect(isPrivateAddress("::1")).toBe(true);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  test("computer_use rejects local and private URLs before fetching", async () => {
    await expect(computerUse({ url: "http://127.0.0.1/admin" })).resolves.toContain(
      "alamat IP privat",
    );
    await expect(computerUse({ url: "http://localhost/admin" })).resolves.toContain(
      "alamat lokal",
    );
    await expect(computerUse({ url: "file:///etc/passwd" })).resolves.toContain(
      "hanya membuka URL http",
    );
  });

  test("computer_use explains unsupported actions", async () => {
    await expect(
      computerUse({ action: "click", url: "https://example.com" }),
    ).resolves.toContain("hanya bisa membuka");
  });

  test("programmatic tool calling never claims execution", () => {
    const out = programmaticToolCalling();
    expect(out).toContain("belum bisa menjalankan kode");
    expect(out).toContain("Jangan mengarang hasil eksekusi");
  });
});
