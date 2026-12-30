import { publishSourceArtifacts } from "../artifact-tools";
import { decryptSecret, encryptSecret } from "../crypto";
import { sql, withTenant } from "../db";
import type { CodingAgentLoopResult } from "./agent-run";
import { describeChanges } from "./changes";
import {
  applySourcePatch,
  findProject,
  projectToolError,
  readProjectTool,
  readSource,
  storeSource,
  validateFiles,
  validateStackManifest,
  type Project,
  type ProjectMigration,
  type ProjectScope,
} from "./projects";
import { initialFiles, stacks } from "./stacks";
import {
  canonicalArguments,
  recoveryPauseFrom,
  RunRecoveryPause,
  type RunOperationOwner,
} from "../agent-runtime/decisions";
import {
  assertOperationOwnership,
  assertRunOwnership,
  recordOperationReceipt,
  type OperationReceipt,
  type ReconciledOperation,
} from "../agent-runtime/operation-context";

type Files = Record<string, string>;
interface MigrationState {
  schemaVersion: 1;
  projectId: string;
  proposal: ProjectMigration;
  previous: Files;
  seed: Files;
  files: Files;
  patchFailed: boolean;
  finalResult?: CodingAgentLoopResult;
  outputRevisionIds?: string[];
}
interface MigrationRow {
  run_id: string;
  project_id: string;
  proposal_id: string;
  base_revision: number;
  draft_version: number | string;
  status: "draft" | "committed";
  encrypted_state: string;
  committed_revision: number | null;
  message_id: string | null;
}
export interface SavedProjectMigration {
  state: MigrationState;
  row: MigrationRow;
}

function pause(message: string): never {
  throw new RunRecoveryPause("operation_uncertain", message);
}

function decode(row: MigrationRow): SavedProjectMigration {
  try {
    const state = JSON.parse(decryptSecret(row.encrypted_state)) as MigrationState;
    if (
      state.schemaVersion !== 1 ||
      state.projectId !== row.project_id ||
      state.proposal.id !== row.proposal_id ||
      state.proposal.revision !== row.base_revision
    ) {
      return pause("Saved migration identity does not match its project or proposal.");
    }
    for (const files of [state.previous, state.seed, state.files]) {
      if (
        !files ||
        Array.isArray(files) ||
        Object.values(files).some((value) => typeof value !== "string")
      ) {
        return pause("Saved migration files are invalid.");
      }
      validateFiles(new Map(Object.entries(files)));
    }
    if (
      typeof state.patchFailed !== "boolean" ||
      !Number.isFinite(state.proposal.expiresAt) ||
      !Object.hasOwn(stacks, state.proposal.stack.profile)
    ) {
      return pause("Saved migration state is incompatible.");
    }
    if (
      state.finalResult &&
      (state.finalResult.status !== "completed" ||
        typeof state.finalResult.content !== "string" ||
        !state.finalResult.content.trim() ||
        !Array.isArray(state.finalResult.messages) ||
        !Array.isArray(state.finalResult.toolEvents) ||
        !Number.isSafeInteger(state.finalResult.rounds) ||
        state.finalResult.rounds < 0)
    ) {
      return pause("Saved migration final result is incompatible.");
    }
    if (row.status === "committed" && !state.finalResult) {
      return pause("Committed migration has no definitive final result.");
    }
    return { state, row };
  } catch {
    return pause(
      "Saved migration cannot be restored; inspect its encrypted state before continuing.",
    );
  }
}

export async function loadProjectMigration(scope: ProjectScope, runId: string, db?: typeof sql) {
  const read = async (tx: typeof sql) => {
    const [row] = await tx<
      MigrationRow[]
    >`SELECT m.* FROM agent_project_migrations m JOIN coding_runs r ON r.id=m.run_id
      WHERE m.run_id=${runId} AND m.organization_id=${scope.orgId} AND m.user_id=${scope.userId}
        AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} AND r.conversation_id=${scope.conversationId}
        AND r.runtime='openai-agents'`;
    return row ? decode(row) : null;
  };
  return db ? read(db) : withTenant(scope.orgId, scope.userId, read);
}

function validateCurrent(saved: SavedProjectMigration, project: Project | undefined) {
  if (!project || project.id !== saved.state.projectId)
    return pause("Migration project is no longer available in this conversation.");
  if (saved.row.status === "committed") {
    if (project.revision !== saved.row.committed_revision)
      return pause(
        "Project changed after migration commit; reconcile its revision before publishing the saved result.",
      );
  } else if (
    project.revision !== saved.state.proposal.revision ||
    project.pending_migration?.id !== saved.state.proposal.id ||
    project.pending_migration.expiresAt <= Date.now()
  ) {
    return pause(
      "Migration proposal expired or its base revision changed. Review the current project before continuing.",
    );
  }
}

/** A receipt proves the exact draft version/output, never a license to repeat a staged patch. */
export async function reconcileMigrationStage(
  scope: ProjectScope,
  receipt: OperationReceipt,
): Promise<ReconciledOperation | null> {
  const saved = await loadProjectMigration(scope, receipt.resourceId);
  if (
    !saved ||
    saved.row.status !== "draft" ||
    saved.state.projectId !== receipt.data.projectId ||
    saved.state.proposal.id !== receipt.data.proposalId ||
    Number(saved.row.draft_version) !== receipt.data.draftVersion ||
    typeof receipt.data.output !== "string"
  )
    return null;
  validateCurrent(saved, await findProject(scope));
  return { output: receipt.data.output, recoveryState: { projectId: saved.state.projectId } };
}

/** Application-owned migration state; SDK tools still pass through the normal decision ledger. */
export class DurableProjectMigration {
  private saved?: SavedProjectMigration;
  private owner?: RunOperationOwner;

  constructor(
    private readonly scope: ProjectScope,
    private readonly project: Project,
    private readonly proposal: ProjectMigration,
  ) {}

  async initialize(owner: RunOperationOwner) {
    if (
      owner.organizationId !== this.scope.orgId ||
      owner.userId !== this.scope.userId ||
      owner.conversationId !== this.scope.conversationId ||
      owner.runtime !== "openai-agents"
    ) {
      throw new RunRecoveryPause(
        "operation_mismatch",
        "Migration owner does not match the authorized run.",
      );
    }
    this.saved = await withTenant(this.scope.orgId, this.scope.userId, async (db) => {
      await assertRunOwnership(db, owner);
      let saved = await loadProjectMigration(this.scope, owner.id, db);
      if (!saved) {
        const current = await findProject(this.scope, db, true);
        if (
          !current ||
          current.id !== this.project.id ||
          current.revision !== this.proposal.revision ||
          current.pending_migration?.id !== this.proposal.id ||
          current.pending_migration.expiresAt <= Date.now()
        ) {
          return pause("Migration confirmation no longer matches the current project revision.");
        }
        const previous = await readSource(current);
        const seed = new Map(Object.entries(previous));
        if (stacks[this.proposal.stack.profile].runtime === "vite") {
          for (const path of [
            "vite.config.js",
            "vite.config.ts",
            "vite.config.mjs",
            "vite.config.mts",
            "vite.config.cjs",
            "vite.config.cts",
            "package-lock.json",
            "pnpm-lock.yaml",
            "yarn.lock",
            "bun.lock",
          ])
            seed.delete(path);
        }
        for (const [path, content] of Object.entries(initialFiles(this.proposal.stack)))
          seed.set(path, content);
        validateFiles(seed);
        const files = Object.fromEntries(seed);
        const state: MigrationState = {
          schemaVersion: 1,
          projectId: current.id,
          proposal: this.proposal,
          previous,
          seed: files,
          files,
          patchFailed: false,
        };
        await assertRunOwnership(db, owner);
        await db`INSERT INTO agent_project_migrations(run_id,organization_id,user_id,project_id,proposal_id,base_revision,encrypted_state)
          VALUES(${owner.id},${owner.organizationId},${owner.userId},${current.id},${this.proposal.id},${this.proposal.revision},${encryptSecret(JSON.stringify(state))})
          ON CONFLICT(run_id) DO NOTHING`;
        saved = await loadProjectMigration(this.scope, owner.id, db);
      }
      if (
        !saved ||
        saved.state.projectId !== this.project.id ||
        saved.state.proposal.id !== this.proposal.id
      ) {
        return pause("Stored migration does not match this run's confirmed proposal.");
      }
      validateCurrent(saved, await findProject(this.scope, db));
      return saved;
    });
    this.owner = owner;
  }

  private initialized() {
    if (!this.owner || !this.saved)
      return pause("Migration draft must be initialized before dispatch.");
    return { owner: this.owner, saved: this.saved };
  }

  preparedResult(): CodingAgentLoopResult | undefined {
    const { saved } = this.initialized();
    return structuredClone(saved.state.finalResult);
  }

  outputRevisionIds() {
    return [...(this.initialized().saved.state.outputRevisionIds ?? [])];
  }

  readonly runTool = async (name: string, args: unknown): Promise<string> => {
    const { owner, saved } = this.initialized();
    if (saved.row.status === "committed")
      return pause("A committed migration cannot dispatch more draft operations.");
    if (name !== "apply_patch") {
      try {
        return JSON.stringify(readProjectTool(saved.state.files, name, args));
      } catch (error) {
        return projectToolError(error);
      }
    }
    const next = await withTenant(this.scope.orgId, this.scope.userId, async (db) => {
      const operation = await assertOperationOwnership(db, this.scope);
      if (
        !operation ||
        operation.call.name !== name ||
        operation.owner.id !== owner.id ||
        operation.owner.leaseVersion !== owner.leaseVersion ||
        operation.owner.leaseOwner !== owner.leaseOwner
      ) {
        throw new RunRecoveryPause(
          "operation_mismatch",
          "Staging a migration requires its saved SDK operation.",
        );
      }
      const [row] = await db<MigrationRow[]>`SELECT * FROM agent_project_migrations
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
        FOR UPDATE`;
      if (!row) return pause("Migration draft disappeared before staging.");
      const current = decode(row);
      validateCurrent(current, await findProject(this.scope, db));
      if (row.status !== "draft") return pause("Migration has already committed.");
      const state = structuredClone(current.state);
      delete state.finalResult;
      let output: string;
      try {
        const candidate = new Map(Object.entries(state.files));
        const changes = await applySourcePatch(candidate, args);
        if (changes.some((change) => change.path === "package.json"))
          validateStackManifest(state.proposal.stack, candidate);
        state.files = Object.fromEntries(candidate);
        state.patchFailed = false;
        output = JSON.stringify({ ok: true, data: { staged: true, changes } });
      } catch (error) {
        state.patchFailed = true;
        output = projectToolError(error);
      }
      const version = Number(row.draft_version) + 1;
      await db`UPDATE agent_project_migrations SET encrypted_state=${encryptSecret(JSON.stringify(state))},draft_version=${version},updated_at=now()
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      await recordOperationReceipt(db, this.scope, {
        kind: "project-migration-stage",
        resourceId: owner.id,
        data: {
          projectId: state.projectId,
          proposalId: state.proposal.id,
          draftVersion: version,
          output,
        },
      });
      return { output, saved: { state, row: { ...row, draft_version: version } } };
    });
    this.saved = next.saved;
    return next.output;
  };

  async commit(
    signal: AbortSignal,
    result: CodingAgentLoopResult,
    publishArtifacts: boolean,
  ): Promise<string | null> {
    const { owner } = this.initialized();
    // Persist the final decision before any project/R2 mutation, so recovery never needs another model call.
    this.saved = await withTenant(this.scope.orgId, this.scope.userId, async (db) => {
      await assertRunOwnership(db, owner);
      const [row] = await db<MigrationRow[]>`SELECT * FROM agent_project_migrations
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
        FOR UPDATE`;
      if (!row) return pause("Migration draft disappeared before preparing its final result.");
      const saved = decode(row);
      validateCurrent(saved, await findProject(this.scope, db));
      if (result.status !== "completed" || result.clarification || !result.content.trim())
        return pause("Migration cannot commit without a definitive final answer.");
      if (saved.state.finalResult) {
        if (canonicalArguments(saved.state.finalResult) !== canonicalArguments(result))
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Migration final decision does not match its saved result.",
          );
        return saved;
      }
      const [pending] = await db`SELECT id FROM agent_run_decisions
          WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
            AND status='pending' LIMIT 1`;
      const [uncertain] = await db`SELECT id FROM agent_tool_executions
          WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
            AND status IN ('pending','running','uncertain') LIMIT 1`;
      if (pending || uncertain)
        return pause("Migration has an unresolved SDK decision or tool result.");
      saved.state.finalResult = structuredClone(result);
      await db`UPDATE agent_project_migrations SET encrypted_state=${encryptSecret(JSON.stringify(saved.state))},updated_at=now()
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      return saved;
    });
    const committed = await withTenant(this.scope.orgId, this.scope.userId, async (db) => {
      await this.lockPublication(db, owner);
      const [row] = await db<MigrationRow[]>`SELECT * FROM agent_project_migrations
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
        FOR UPDATE`;
      if (!row) return pause("Migration draft disappeared before commit.");
      const current = decode(row);
      const project = await findProject(this.scope, db, true);
      validateCurrent(current, project);
      if (row.status === "committed") return { saved: current, failure: null };
      if (signal.aborted)
        return {
          saved: current,
          failure: "Migrasi dihentikan. Proyek masih memakai stack sebelumnya.",
        };
      if (result.status !== "completed" || result.clarification || !result.content.trim())
        return pause("Migration cannot commit without a definitive final answer.");
      const [pending] = await db`SELECT id FROM agent_run_decisions
          WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
            AND status='pending' LIMIT 1`;
      const [uncertain] = await db`SELECT id FROM agent_tool_executions
          WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
            AND status IN ('pending','running','uncertain') LIMIT 1`;
      if (pending || uncertain)
        return pause("Migration has an unresolved SDK decision or tool result.");
      const state = structuredClone(current.state);
      const files = new Map(Object.entries(state.files));
      const changed =
        Object.keys(state.files).length !== Object.keys(state.seed).length ||
        Object.entries(state.files).some(([path, content]) => state.seed[path] !== content);
      if (!changed || state.patchFailed)
        return {
          saved: current,
          failure:
            "Agent belum menyiapkan perubahan yang lengkap. Proyek masih memakai stack sebelumnya.",
        };
      if (
        (stacks[state.proposal.stack.profile].runtime && !files.has("index.html")) ||
        !files.has("README.md")
      )
        return {
          saved: current,
          failure:
            "Draft migrasi belum memiliki file yang diperlukan. Proyek masih memakai stack sebelumnya.",
        };
      try {
        validateStackManifest(state.proposal.stack, files);
      } catch (error) {
        return {
          saved: current,
          failure: JSON.parse(projectToolError(error)).error.message as string,
        };
      }
      const revision = project!.revision + 1;
      const source = await storeSource(project!.id, revision, state.files);
      signal.throwIfAborted();
      await assertRunOwnership(db, owner);
      await db`UPDATE coding_projects SET stack=${db.json(state.proposal.stack)},files=${source.files},source_key=${source.key},revision=${revision},pending_migration=NULL,
        build_status='idle',build_error=NULL,preview_url=NULL,preview_expires_at=NULL,updated_at=now(),build_attempt=NULL
        WHERE id=${project!.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      if (publishArtifacts) {
        const contents = [...new Set([...Object.keys(state.previous), ...Object.keys(state.files)])]
          .map((path) => ({
            path,
            before: state.previous[path] ?? null,
            after: state.files[path] ?? null,
          }))
          .filter((file) => file.before !== file.after);
        const outputs = new Map<string, string>();
        await publishSourceArtifacts(this.scope, `project:${project!.id}`, contents, outputs, db);
        state.outputRevisionIds = [...outputs.values()];
        const changes = describeChanges(contents).changes;
        if (changes.length) {
          await db`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,stage,changes)
            VALUES(${this.scope.conversationId},${this.scope.orgId},${this.scope.userId},${owner.id},'applied',${db.json(changes)})`;
          await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
            VALUES(${this.scope.conversationId},${this.scope.orgId},${this.scope.userId},${owner.id},'diff.applied',${db.json({ changes, approval: null })})`;
        }
      }
      state.finalResult = structuredClone(result);
      signal.throwIfAborted();
      await assertRunOwnership(db, owner);
      await db`UPDATE agent_project_migrations SET status='committed',committed_revision=${revision},encrypted_state=${encryptSecret(JSON.stringify(state))},updated_at=now()
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      return {
        saved: {
          state,
          row: { ...row, status: "committed" as const, committed_revision: revision },
        },
        failure: null,
      };
    });
    this.saved = committed.saved;
    return committed.failure;
  }

  /** Serialize with branch changes and event publication before acquiring the run fence. */
  private async lockPublication(db: typeof sql, owner: RunOperationOwner) {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${this.scope.conversationId},0))`;
    const [conversation] =
      await db`SELECT id FROM conversations WHERE id=${this.scope.conversationId}
      AND organization_id=${this.scope.orgId} AND user_id=${this.scope.userId} FOR UPDATE`;
    if (!conversation) return pause("Migration conversation is no longer available.");
    await assertRunOwnership(db, owner);
  }

  /** Persist the final message/run status and its migration publication identity together. */
  async publish<T>(
    write: (db: typeof sql, messageId: string | null) => Promise<{ id: string; value: T }>,
  ): Promise<T> {
    const { owner } = this.initialized();
    return withTenant(this.scope.orgId, this.scope.userId, async (db) => {
      await this.lockPublication(db, owner);
      const [row] = await db<MigrationRow[]>`SELECT * FROM agent_project_migrations
        WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
        FOR UPDATE`;
      if (!row || row.status !== "committed")
        return pause("Migration result cannot publish without a committed revision.");
      validateCurrent(decode(row), await findProject(this.scope, db));
      const result = await write(db, row.message_id);
      if (!row.message_id)
        await db`UPDATE agent_project_migrations SET message_id=${result.id},updated_at=now()
          WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      return result.value;
    }).catch((error) => {
      if (recoveryPauseFrom(error)) throw error;
      return pause(
        "Migration result publication could not be confirmed. Recover the same committed migration before continuing.",
      );
    });
  }
}
