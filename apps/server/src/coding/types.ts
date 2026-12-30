export type ErrorCode =
  | "invalid_input"
  | "path_outside_workspace"
  | "not_found"
  | "already_exists"
  | "patch_conflict"
  | "command_denied"
  | "command_failed"
  | "approval_required"
  | "timeout"
  | "cancelled"
  | "no_workspace"
  | "github_not_connected"
  | "backend_error";

export interface ToolError {
  code: ErrorCode;
  message: string;
}

export interface ToolExecutionResult {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  durationMs?: number;
  truncated?: boolean;
  data?: unknown;
  error?: ToolError;
}

export interface RunOptions {
  log?: import("./session").LogSink;
  baseVersion?: string;
  patchResult?: (
    result: ReturnType<typeof import("./changes").describeChanges>,
    stale?: boolean,
  ) => void;
  appliedFiles?: (files: import("./changes").Contents[]) => void;
  signal?: AbortSignal;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
}

export interface ListFilesInput {
  path: string;
}
export interface ReadFileInput {
  path: string;
  startLine?: number;
  endLine?: number;
}
export interface SearchFilesInput {
  query: string;
  path?: string;
  maxResults?: number;
}
export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}
export interface ExecInput {
  command: string;
  cwd?: string;
  timeoutMs?: number;
}

export type PatchOp =
  | { type: "write"; path: string; content: string }
  | { type: "replace"; path: string; oldText: string; newText: string }
  | { type: "delete"; path: string };

export interface ApplyPatchInput {
  ops: PatchOp[];
}

export interface WorkspaceStatus {
  id: string;
  state: string;
  changedFiles: string[];
  raw: string;
}

export interface GitCredentials {
  token: string;
  login: string;
  email: string;
}
export type CredentialsProvider = (userId: string) => Promise<GitCredentials | null>;

export interface CodingWorkspace {
  id: string;
  rootPath: string;

  list(input: ListFilesInput, opts?: RunOptions): Promise<ToolExecutionResult>;
  readFile(input: ReadFileInput, opts?: RunOptions): Promise<ToolExecutionResult>;
  search(input: SearchFilesInput, opts?: RunOptions): Promise<ToolExecutionResult>;
  propose?(
    input: ApplyPatchInput,
    opts?: RunOptions,
  ): Promise<ReturnType<typeof import("./changes").describeChanges>>;
  applyPatch(input: ApplyPatchInput, opts?: RunOptions): Promise<ToolExecutionResult>;
  exec(input: ExecInput, opts?: RunOptions): Promise<ToolExecutionResult>;
  status(opts?: RunOptions): Promise<ToolExecutionResult>;
  diff(opts?: RunOptions): Promise<ToolExecutionResult>;
  /** Stages everything and commits locally. Never touches the network. */
  commit?(input: { message: string }, opts?: RunOptions): Promise<ToolExecutionResult>;
  /** Pushes HEAD to origin. `token` is used for this call only and never stored in the workspace. */
  push?(input: { branch?: string; token: string }, opts?: RunOptions): Promise<ToolExecutionResult>;
  start?(): Promise<void>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}
