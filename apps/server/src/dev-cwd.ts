import { resolve } from "node:path";

// Bun watches from the monorepo root. Keep relative server paths scoped to apps/server.
process.chdir(resolve(import.meta.dir, ".."));
