import { readFile } from "node:fs/promises";
import { ImageBuilder } from "@daytona/sdk-v2/v2";
import { browserControllerFiles } from "../controller-assets";

export async function browserV2ImageBuilder(engine: "blood" | "chromium" = "blood") {
  const { assets, manifest } = await browserControllerFiles();
  let builder = ImageBuilder.fromDockerfile(
    await readFile(
      new URL(
        `../../../browser-${engine === "blood" ? "light" : "full"}.Dockerfile`,
        import.meta.url,
      ),
      "utf8",
    ),
  )
    .user("root")
    .runCommands("mkdir -p /opt/kataku-browser/controller");
  for (const { name, bytes } of assets)
    builder = builder.runCommands(
      `echo '${bytes.toString("base64")}' | base64 -d > /opt/kataku-browser/controller/${name}`,
    );
  builder = builder
    .runCommands(
      `echo '${Buffer.from(JSON.stringify(manifest)).toString("base64")}' | base64 -d > /opt/kataku-browser/controller/manifest.json`,
      "cc -O2 -Wall -Wextra -Werror /opt/kataku-browser/controller/no-network.c -o /opt/kataku-browser/no-network && chmod 755 /opt/kataku-browser/no-network",
    )
    .user("node");
  return { builder, manifest };
}
