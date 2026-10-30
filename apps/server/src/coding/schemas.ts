import { z } from "zod";

const path = z.string().min(1).max(500);

export const fileListSchema = z.object({ path: path.default(".") });

export const fileReadSchema = z
  .object({
    path,
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  })
  .refine((v) => v.endLine === undefined || v.startLine === undefined || v.endLine >= v.startLine, {
    message: "endLine must be >= startLine",
  });

export const fileSearchSchema = z.object({
  query: z.string().min(1).max(200),
  path: path.optional(),
  maxResults: z.number().int().min(1).max(200).optional(),
});

const patchOp = z.discriminatedUnion("type", [
  z.object({ type: z.literal("write"), path, content: z.string().max(500_000) }),
  z.object({
    type: z.literal("replace"),
    path,
    oldText: z.string().min(1).max(100_000),
    newText: z.string().max(100_000),
  }),
  z.object({ type: z.literal("delete"), path }),
]);

export const applyPatchSchema = z.object({ ops: z.array(patchOp).min(1).max(50) });

export const commandRunSchema = z.object({
  command: z.string().min(1).max(2000),
  cwd: path.optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional(),
});

export const workspaceCreateSchema = z.object({
  repositoryUrl: z.string().url().optional(),
  branch: z.string().min(1).max(200).optional(),
});

/** Conservative ref name: no leading dash or dot-dot, so it can never be parsed as a git option. */
export const branchNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Invalid branch name")
  .refine(
    (b) => !b.includes("..") && !b.includes("//") && !b.endsWith("/") && !b.endsWith(".lock"),
    "Invalid branch name",
  );

export const gitCommitSchema = z.object({
  message: z
    .string()
    .min(1)
    .max(500)
    .refine((m) => !m.includes("\0"), "Invalid message"),
});

export const gitPushSchema = z.object({ branch: branchNameSchema.optional() });

export const emptySchema = z.object({}).passthrough();
