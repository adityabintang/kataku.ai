import { currentLiveAnswer, useLive } from "./CodingLive";
import type { Agent } from "@kataku/shared-types";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  CloudUpload,
  Copy,
  Ellipsis,
  FileText,
  Folder,
  FolderOpen,
  History,
  LogOut,
  MessageCircle,
  PanelLeft,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  ScrollText,
  Search,
  Settings2,
  Share2,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getOrgId, setOrgId } from "./api";
import Brand from "./Brand";
import AgentQualitySettings from "./AgentQualitySettings";
import Docs from "./Docs";
import GithubPanel, { GithubMark, type PickedRepo } from "./GithubPanel";
import Landing from "./Landing";
import LogoMark from "./LogoMark";
import ProjectPanel, { useCodingProject } from "./ProjectPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import { QuestionForm } from "./chat/QuestionForm";
import ChatThread from "./chat/ChatThread";
import { Context } from "./chat/agent-state";
import { Attachment as AttachmentChip, ModelSelector, PromptInput } from "./chat/composer";
import { FENCE } from "./chat/message-text";
import { formatBytes } from "./chat/primitives";
import { ACTIVE_STATUSES, type Approval, type CodingRun, latestUsage, resumedRun } from "./chat/run-view";
import { MessageScroller } from "./chat/thread";
import "./chat/chat.css";
import {
  ArtifactDialog, artifactContextLimit, artifactExtensions, artifactFileLimit,
  reasoningLabels, uploadArtifact, type Artifact, type ChatMode, type ReasoningEffort,
} from "./ChatArtifacts";

type Any = any;
type View = "landing" | "auth" | "docs";

export default function App() {
  const [user, setUser] = useState<Any>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("landing");
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  useEffect(() => {
    api("/api/me")
      .then((d) => setUser(d.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (location.pathname === "/docs") setView("docs");
    else if (
      location.pathname === "/verify-email" ||
      location.pathname === "/reset-password" ||
      location.pathname === "/accept-invitation"
    )
      setView("auth");
  }, []);
  if (loading)
    return (
      <div className="app-loading" role="status">
        <LogoMark className="app-loading-mark" aria-hidden="true" focusable="false" />
        <span>Memuat kataku.ai...</span>
      </div>
    );
  if (!user) {
    if (view === "docs")
      return (
        <Docs
          onLogin={() => {
            setAuthMode("login");
            setView("auth");
          }}
          onRegister={() => {
            setAuthMode("register");
            setView("auth");
          }}
          onBack={() => {
            history.pushState(null, "", "/");
            setView("landing");
          }}
        />
      );
    if (view === "landing")
      return (
        <Landing
          onLogin={() => {
            setAuthMode("login");
            setView("auth");
          }}
          onRegister={() => {
            setAuthMode("register");
            setView("auth");
          }}
          onDocs={() => {
            history.pushState(null, "", "/docs");
            setView("docs");
          }}
        />
      );
    return <Auth initialMode={authMode} onDone={setUser} onBack={() => setView("landing")} />;
  }
  if (view === "docs")
    return (
      <Docs
        loggedIn
        onLogin={() => {
          history.pushState(null, "", "/");
          setView("landing");
        }}
        onRegister={() => {
          history.pushState(null, "", "/");
          setView("landing");
        }}
        onBack={() => {
          history.pushState(null, "", "/");
          setView("landing");
        }}
      />
    );
  return (
    <Dashboard
      user={user}
      onLogout={() => {
        setUser(null);
        setView("landing");
      }}
      onDocs={() => {
        history.pushState(null, "", "/docs");
        setView("docs");
      }}
    />
  );
}

function Auth({
  onDone,
  initialMode,
  onBack,
}: {
  onDone: (u: Any) => void;
  initialMode: "login" | "register";
  onBack: () => void;
}) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  useEffect(() => setMode(initialMode), [initialMode]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const params = new URLSearchParams(location.search);
  const token = params.get("token");
  useEffect(() => {
    if (location.pathname === "/verify-email" && token)
      api("/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) })
        .then(() => setInfo("Email terverifikasi. Silakan masuk."))
        .catch((e) => setErr(e.message));
    if (location.pathname === "/reset-password" && token)
      setInfo("Gunakan formulir reset di bawah dengan token kamu.");
  }, [token]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setInfo("");
    try {
      const d = await api(mode === "login" ? "/api/auth/login" : "/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ email, password, name }),
      });
      if (d.needsVerification) setInfo("Periksa email untuk verifikasi, lalu masuk.");
      else {
        const me = await api("/api/me");
        onDone(me.user);
      }
    } catch (e: any) {
      setErr(e.message);
    }
  }
  const isLogin = mode === "login";
  return (
    <div className="auth-shell">
      <aside className="auth-side">
        <Brand inverse />
        <div className="auth-quote">
          <h1>
            {isLogin ? (
              <>
                Lanjutkan percakapan <em>terakhir agentmu.</em>
              </>
            ) : (
              <>
                Agent pertamamu mulai dari <em>satu identitas yang jelas.</em>
              </>
            )}
          </h1>
          <p>
            Dashboard dan Telegram membuka percakapan yang sama. Setiap agent menyimpan tools,
            skills, dan memory-nya sendiri.
          </p>
        </div>
        <div className="auth-thread" aria-hidden="true">
          <div className="auth-thread-row">
            <span className="auth-thread-where">Dashboard</span>
            <p>Siapkan ringkasan laporan minggu ini.</p>
          </div>
          <div className="auth-thread-row is-accent">
            <span className="auth-thread-where">Telegram</span>
            <p>Kirim versi singkatnya saja.</p>
          </div>
        </div>
        <p className="auth-side-foot">Biaya model memakai kunci API milik organisasimu sendiri.</p>
      </aside>
      <div className="auth-main">
        <button type="button" className="ghost small auth-back" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          Kembali ke beranda
        </button>
        <form className="auth" onSubmit={submit}>
          <span className="auth-brand">
            <Brand />
          </span>
          <div className="auth-switch" role="group" aria-label="Pilih cara masuk">
            <button
              type="button"
              aria-pressed={isLogin}
              onClick={() => {
                setMode("login");
                setErr("");
              }}
            >
              Masuk
            </button>
            <button
              type="button"
              aria-pressed={!isLogin}
              onClick={() => {
                setMode("register");
                setErr("");
              }}
            >
              Buat akun
            </button>
          </div>
          <div className="auth-head">
            <h1>{isLogin ? "Selamat datang kembali" : "Buat ruang kerjamu"}</h1>
            <p className="muted">
              {isLogin
                ? "Masuk untuk melanjutkan ke agent kamu."
                : "Organisasi pertamamu dibuat bersama akun ini. Agent yang kamu buat bersifat privat milikmu."}
            </p>
          </div>
          <a className="button-link secondary auth-oauth" href="/api/auth/oauth/github">
            <GithubMark />
            {isLogin ? "Masuk dengan GitHub" : "Daftar dengan GitHub"}
          </a>
          <p className="auth-divider">
            <span>atau dengan email</span>
          </p>
          {!isLogin && (
            <label>
              Nama
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                placeholder="Nama lengkap"
              />
            </label>
          )}
          <label>
            Email
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              required
              autoComplete="email"
              placeholder="nama@perusahaan.com"
            />
          </label>
          <label>
            <span className="auth-label-row">
              Kata sandi
              {isLogin && (
                <button
                  type="button"
                  className="auth-link"
                  onClick={async () => {
                    setErr("");
                    if (!email) {
                      setErr("Isi email dulu, lalu pilih Lupa kata sandi.");
                      return;
                    }
                    try {
                      await api("/api/auth/forgot-password", {
                        method: "POST",
                        body: JSON.stringify({ email }),
                      });
                      setInfo("Jika akun ada, email reset dikirim (perlu SMTP).");
                    } catch (e: any) {
                      setErr(e.message);
                    }
                  }}
                >
                  Lupa kata sandi?
                </button>
              )}
            </span>
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              autoComplete={isLogin ? "current-password" : "new-password"}
            />
          </label>
          {location.pathname === "/accept-invitation" && token && (
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  await api("/api/invitations/accept", {
                    method: "POST",
                    body: JSON.stringify({ token }),
                  });
                  setInfo("Undangan diterima.");
                } catch (e: any) {
                  setErr(e.message);
                }
              }}
            >
              Terima undangan
            </button>
          )}
          {err && (
            <div className="error" role="alert">
              {err}
            </div>
          )}
          {info && (
            <div className="info" role="status">
              {info}
            </div>
          )}
          <button type="submit" className="primary auth-submit">
            {isLogin ? "Masuk" : "Buat akun"}
          </button>
          <p className="auth-foot">
            {isLogin ? "Belum punya akun?" : "Sudah punya akun?"}{" "}
            <button
              type="button"
              className="auth-link"
              onClick={() => setMode(isLogin ? "register" : "login")}
            >
              {isLogin ? "Buat akun" : "Masuk"}
            </button>
          </p>
        </form>
      </div>
    </div>
  );
}

const TEXT_EXTENSIONS = artifactExtensions;
const MAX_FILE_BYTES = artifactFileLimit;
const MAX_TOTAL_BYTES = artifactContextLimit;
type Attachment = {
  id: string;
  kind: "file" | "folder" | "repo";
  name: string;
  /** Branch label shown under a repo chip. */
  detail?: string;
  bytes: number;
  status: "membaca" | "siap" | "gagal";
  done: number;
  total: number;
  skipped: number;
  error?: string;
  parts: { name: string; text: string }[];
  artifacts?: Artifact[];
};

function isReadable(file: File) {
  return TEXT_EXTENSIONS.includes(file.name.split(".").pop()?.toLowerCase() ?? "");
}

function Dashboard({
  user,
  onLogout,
  onDocs,
}: {
  user: Any;
  onLogout: () => void;
  onDocs: () => void;
}) {
  const [orgs, setOrgs] = useState<Any[]>([]);
  const [orgId, setOrg] = useState(getOrgId());
  const [agents, setAgents] = useState<Any[]>([]);
  const [agent, setAgent] = useState<Any>(null);
  const [convs, setConvs] = useState<Any[]>([]);
  const [msgs, setMsgs] = useState<Any[]>([]);
  const [continuation, setContinuation] = useState<{ count: number; messageId: string } | null>(null);
  const [anchorToken, setAnchorToken] = useState(0);
  const applyView = useCallback((view: Any) => {
    setMsgs(view.messages ?? []);
    setContinuation(view.continuation ?? null);
  }, []);
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");
  const [members, setMembers] = useState<Any[]>([]);
  const [invites, setInvites] = useState<Any[]>([]);
  const [channels, setChannels] = useState<Any[]>([]);
  const [channelUsers, setChannelUsers] = useState<Any[]>([]);
  const [memory, setMemory] = useState<Any[]>([]);
  const [skills, setSkills] = useState<Any[]>([]);
  const [tasks, setTasks] = useState<Any[]>([]);
  const [codingRuns, setCodingRuns] = useState<CodingRun[]>([]);
  const [activeRuns, setActiveRuns] = useState<CodingRun[]>([]);
  const [runActionId, setRunActionId] = useState<string | null>(null);
  const [shellApprovals, setShellApprovals] = useState<Approval[]>([]);
  const [shellNotice, setShellNotice] = useState("");
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [newOrgName, setNewOrgName] = useState("");
  const [newAgentName, setNewAgentName] = useState("");
  const [sending, setSending] = useState(false);
  const [mobileTab, setMobileTab] = useState<"agents" | "chat">("chat");
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => {
    const updateViewportWidth = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", updateViewportWidth);
    return () => window.removeEventListener("resize", updateViewportWidth);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<string | null>(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const currentConversation = useRef(activeConvId);
  const viewVersion = useRef(0);
  const threadRequest = useRef<AbortController | null>(null);
  useEffect(() => () => threadRequest.current?.abort(), []);
  const selectionKey = `kataku_thread:${user.id}:${orgId}:${agent?.id}`;
  useEffect(() => { currentConversation.current = activeConvId; }, [activeConvId]);
  const [draftMode, setDraftMode] = useState<ChatMode>("plan");
  const [conversationModes, setConversationModes] = useState<Record<string, ChatMode>>({});
  const [reasoning, setReasoning] = useState<ReasoningEffort>("auto");
  const [reasoningOptions, setReasoningOptions] = useState<ReasoningEffort[]>(["auto"]);
  const [references, setReferences] = useState<Artifact[]>([]);
  const [artifactDialog, setArtifactDialog] = useState<"picker" | Artifact | null>(null);
  const artifactTrigger = useRef<HTMLElement | null>(null);
  const selectionScope = useRef("");
  selectionScope.current = `${orgId}:${agent?.id ?? ""}:${activeConvId ?? ""}:${viewVersion.current}`;
  const modeKey = activeConvId ? `kataku_chat_mode:${user.id}:${orgId}:${activeConvId}` : null;
  const serverMode = convs.find((item) => item.id === activeConvId)?.mode;
  const storedMode = modeKey ? conversationModes[modeKey] ?? localStorage.getItem(modeKey) : null;
  const chatMode: ChatMode = activeConvId
    ? storedMode === "plan" || storedMode === "agent" ? storedMode : serverMode === "agent" ? "agent" : "plan"
    : draftMode;
  const [projectPanelOpen, setProjectPanelOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(248);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(window.innerWidth);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setLayoutWidth(entry.contentRect.width));
    observer.observe(layoutRef.current!);
    return () => observer.disconnect();
  }, []);
  const railWidth = 56;
  const handleWidth = 12;
  const navigationWidth = railWidth + (sidebarOpen ? sidebarWidth + handleWidth : 0);
  const projectMax = Math.max(320, layoutWidth - navigationWidth - handleWidth);
  // Keep an explicitly maximized panel pinned when the navigation or window changes.
  const [requestedWidth, setRequestedWidth] = useState<number | "max">(420);
  const projectPanelWidth = requestedWidth === "max" ? projectMax : Math.min(requestedWidth, projectMax);
  const projectButton = useRef<HTMLButtonElement>(null);
  const [convQuery, setConvQuery] = useState("");
  const [convSearchOpen, setConvSearchOpen] = useState(false);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingConvTitle, setEditingConvTitle] = useState("");
  const [savingConvId, setSavingConvId] = useState<string | null>(null);
  const [deletingConv, setDeletingConv] = useState<Any | null>(null);
  const [deletingConvBusy, setDeletingConvBusy] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickedSkill, setPickedSkill] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const standaloneId = convs.some((c) => c.id === activeConvId && c.projectMode === "standalone")
    ? activeConvId : null;
  const live = useLive(activeConvId, orgId);
  const liveAnswer = useMemo(() => currentLiveAnswer(live), [live]);
  const finalMessageId = useMemo(() => [...live].reverse().find((event) => event.kind.startsWith("run.") && event.payload.messageId)?.payload.messageId, [live]);
  const missingFinalMessage = finalMessageId && !msgs.some((message) => message.id === finalMessageId);
  useEffect(() => {
    if (!activeConvId || !missingFinalMessage || sending || decidingId) return;
    const controller = new AbortController();
    api(`/api/conversations/${activeConvId}/messages`, { signal: controller.signal, headers: { "X-Organization-Id": orgId } })
      .then((response) => { if (!controller.signal.aborted) applyView(response); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activeConvId, missingFinalMessage, finalMessageId, sending, decidingId, orgId]);
  const previewEvent = useMemo(() => [...live].reverse().find(e => e.kind.startsWith("preview.")), [live]);
  const hasPatch=shellApprovals.some(a=>a.conversationId===activeConvId&&a.toolName==="apply_patch"&&a.status==="executed");
  const [available,setAvailable]=useState("");
  useEffect(()=>{
    if(!activeConvId||standaloneId||(!hasPatch&&!previewEvent))return;
    let current=true;
    api("/api/conversations/"+activeConvId+"/preview").then(r=>{
      if(current)setAvailable(r.project?activeConvId:"");
    }).catch(()=>{});
    return ()=>{current=false};
  },[activeConvId,standaloneId,hasPatch,previewEvent]);
  const project = useCodingProject(standaloneId??(available===activeConvId?activeConvId:null), orgId);
  const [recovering,recover]=useState(false);
  async function recoverPreview(){
    recover(true);
    try{
      await api("/api/conversations/"+activeConvId+"/preview",{method:"POST"});
      setAvailable(activeConvId??"");
      setProjectPanelOpen(true);
    }catch(e){setErr((e as Error).message)}
    finally{recover(false)}
  }
  const autoPreview=project?.previewSupported&&project.files.includes("index.html")?project.id+"/"+project.revision:null;
  useEffect(()=>{
    if(autoPreview)setProjectPanelOpen(true);
  },[autoPreview]);
  async function resumeRun(run: CodingRun, instruction?: string) {
    setErr("");
    setRunActionId(run.id);
    try {
      const result = await api(`/api/coding-runs/${run.id}/resume`, { method: "POST", body: JSON.stringify({ instruction }) });
      const status = result.status === "running" ? "running" : "queued";
      const message = result.message;
      const resumed = resumedRun(run, status, message?.id);
      setActiveRuns(current => [...current.filter(item => item.id !== run.id), resumed]);
      if (currentConversation.current !== activeConvId) return;
      if (message) {
        setMsgs(current => current.some(item => item.id === message.id) ? current : [...current, message]);
        setAnchorToken(token => token + 1);
        setContinuation(null);
      }
      setCodingRuns(current => current.map(item => item.id === run.id ? resumed : item));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setRunActionId(null);
    }
  }
  async function skipClarification(run: CodingRun) {
    setErr("");
    setRunActionId(run.id);
    const version = viewVersion.current;
    try {
      await api(`/api/coding-runs/${run.id}/skip-clarification`, { method: "POST" });
      setActiveRuns(current => current.filter(item => item.id !== run.id));
      if (version === viewVersion.current && activeConvId) await refreshThread(activeConvId, version);
    } catch (error) {
      if (version === viewVersion.current) setErr((error as Error).message);
    } finally {
      setRunActionId(null);
    }
  }
  const stopCommand = (approvalId: string) =>
    void api(`/api/shell-approvals/${approvalId}/stop`, { method: "POST" }).catch((e) => setErr(e.message));
  async function stopAgent() {
    if (!agent) return;
    try {
      const running = codingRuns.filter((run) => ACTIVE_STATUSES.includes(run.status));
      await Promise.all(running.map((run) => api(`/api/coding-runs/${run.id}/stop`, { method: "POST" })));
      await api("/api/chat/stop", { method: "POST", body: JSON.stringify({ agentId: agent.id }) });
      const stopped = new Set(running.map((run) => run.id));
      setCodingRuns((current) => current.map((run) => stopped.has(run.id) ? { ...run, status: "cancelled" } : run));
      setActiveRuns((current) => current.filter((run) => !stopped.has(run.id)));
    } catch (e: any) {
      setErr(e.message);
    }
  }
  const showProject = Boolean(project && projectPanelOpen && mobileTab === "chat");
  const chatCovered = showProject && layoutWidth > 1100 && projectPanelWidth === projectMax;
  const dialogRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepth = useRef(0);

  function chooseMode(mode: ChatMode) {
    if (modeKey) {
      localStorage.setItem(modeKey, mode);
      setConversationModes((current) => ({ ...current, [modeKey]: mode }));
    } else setDraftMode(mode);
  }

  function openArtifact(artifact: "picker" | Artifact, trigger?: HTMLElement | null) {
    artifactTrigger.current = trigger ?? document.activeElement as HTMLElement | null;
    closeMenu();
    setSkillsOpen(false);
    setGithubOpen(false);
    setArtifactDialog(artifact);
  }

  function closeArtifact() {
    setArtifactDialog(null);
    const trigger = artifactTrigger.current;
    requestAnimationFrame(() => (trigger?.isConnected ? trigger : textareaRef.current)?.focus());
  }

  function selectArtifacts(items: Artifact[]) {
    setReferences((current) => [...new Map([...current, ...items].map((item) => [item.revisionId, item])).values()]);
    closeArtifact();
  }

  useEffect(() => {
    const controller = new AbortController();
    setReasoningOptions(["auto"]);
    setReasoning("auto");
    if (agent?.id && orgId) {
      api<{ reasoningEfforts: ReasoningEffort[] }>(`/api/agents/${agent.id}/chat-options`, {
        signal: controller.signal, headers: { "X-Organization-Id": orgId },
      }).then((result) => {
        if (!controller.signal.aborted) setReasoningOptions(result.reasoningEfforts);
      }).catch(() => undefined);
    }
    return () => controller.abort();
  }, [agent?.id, agent?.modelConfig?.model, agent?.modelConfig?.provider, agent?.modelConfig?.baseUrl, orgId]);

  const loadOrgs = useCallback(async () => {
    const d = await api("/api/organizations");
    setOrgs(d.organizations);
    const stored = getOrgId();
    if (d.organizations[0] && !d.organizations.some((o: Any) => o.id === stored)) {
      setOrgId(d.organizations[0].id);
      setOrg(d.organizations[0].id);
    }
  }, []);
  useEffect(() => {
    loadOrgs().catch((e) => setErr(e.message));
  }, [loadOrgs]);
  useEffect(() => {
    if (orgId) setOrgId(orgId);
  }, [orgId]);

  const loadAgents = useCallback(async () => {
    if (!orgId) return;
    const d = await api("/api/agents");
    setAgents(d.agents);
    setAgent((current: Any) =>
      current && d.agents.some((a: Any) => a.id === current.id) ? current : (d.agents[0] ?? null),
    );
  }, [orgId]);
  useEffect(() => {
    loadAgents().catch(() => {});
  }, [loadAgents]);

  const loadAgentData = useCallback(async (preferredConversation?: string) => {
    if (!agent) return;
    const version = viewVersion.current;
    setLoadingData(true);
    try {
    const [c, ch, m, s, t, ar] = await Promise.all([
      api(`/api/agents/${agent.id}/conversations`),
      api(`/api/agents/${agent.id}/channels`),
      api(`/api/agents/${agent.id}/memory`),
      api(`/api/agents/${agent.id}/skills`),
      api(`/api/agents/${agent.id}/tasks`),
      api("/api/agent-runs/active").catch(() => ({ runs: [] })),
    ]);
    setConvs(c.conversations);
    setChannels(ch.channels);
    setMemory(m.memory);
    setSkills(s.skills);
    setTasks(t.tasks);
    setActiveRuns(ar.runs ?? []);
    if (version === viewVersion.current) {
      const selected = preferredConversation ?? sessionStorage.getItem(selectionKey);
      const active = selected === "draft" ? null :
        c.conversations.find((x: Any) => x.id === selected) ??
        c.conversations.find((x: Any) => x.status === "active") ?? c.conversations[0];
      setActiveConvId(active?.id ?? null);
      if (active) await refreshThread(active.id, version);
      else {
        applyView({});
        setShellApprovals([]);
        setCodingRuns([]);
      }
    }
    if (ch.channels[0]) {
      const cu = await api(`/api/channels/${ch.channels[0].id}/users`).catch(() => ({
        channelUsers: [],
      }));
      setChannelUsers(cu.channelUsers);
    }
    } finally {
      setLoadingData(false);
    }
  }, [agent, selectionKey]);
  useEffect(() => {
    threadRequest.current?.abort();
    viewVersion.current++;
    setSending(false);
    setAttachments([]);
    setReferences([]);
    setArtifactDialog(null);
    setDraftMode("plan");
    setPickedSkill(null);
    setProjectPanelOpen(false);
    loadAgentData()
      .catch((e) => setErr(e.message))
      .finally(() => setLoadingData(false));
  }, [loadAgentData]);

  useEffect(() => {
    if (!orgId) return;
    Promise.all([
      api(`/api/organizations/${orgId}/members`),
      api(`/api/organizations/${orgId}/invitations`),
    ])
      .then(([a, b]) => {
        setMembers(a.members);
        setInvites(b.invitations);
      })
      .catch(() => {});
  }, [orgId]);

  async function send(
    text?: string,
    version: { retryMessageId?: string; editMessageId?: string; mode?: ChatMode } = {},
  ) {
    if (!agent) return;
    if (!version.editMessageId && !version.retryMessageId && (text ?? input).trim() === "/new") {
      startNewChat();
      return;
    }
    const selection = viewVersion.current;
    const retry = Boolean(version.retryMessageId);
    const composed = text === undefined && !retry;
    const ready = attachments.filter((a) => a.status === "siap");
    const turnReferences = composed
      ? [...new Map([...references, ...ready.flatMap((item) => item.artifacts ?? [])].map((item) => [item.revisionId, item])).values()]
      : [];
    if (composed && attachments.some((a) => a.status === "membaca")) return;
    let content: string;
    if (retry) content = "/retry";
    else if (composed) {
      const hasRepo = ready.some((a) => a.kind === "repo");
      const body =
        input.trim() ||
        (hasRepo
          ? "Siapkan repositori ini di workspace, lalu jelaskan struktur dan cara menjalankannya."
          : ready.length || turnReferences.length
            ? "Baca lampiran ini dan ringkas isinya."
            : "");
      const blocks = ready
        .flatMap((a) => a.parts)
        .map((p) => `\n\n[lampiran: ${p.name}]\n${FENCE}\n${p.text}\n${FENCE}`)
        .join("");
      const skillPrefix =
        pickedSkill && body && !body.startsWith("/") ? `/skill ${pickedSkill} ` : "";
      content = body ? `${skillPrefix}${body}${blocks}` : "";
    } else content = text ?? "";
    if (!content.trim() || sending) return;
    if (turnReferences.length > 64 || turnReferences.reduce((sum, item) => sum + item.bytes, 0) > MAX_TOTAL_BYTES) {
      setErr("Lepas sebagian lampiran agar pesan memakai maksimal 64 artifact dan 400 KB.");
      return;
    }
    const hasRepository = composed && ready.some((item) => item.kind === "repo");
    if (hasRepository && chatMode !== "agent") {
      setErr("Pilih Agent untuk membuka repositori di workspace.");
      return;
    }
    let conversationId = hasRepository && standaloneId ? null : activeConvId;
    const temporaryId = crypto.randomUUID();
    const mode = version.mode ?? chatMode;
    const headers = { "X-Organization-Id": orgId, "Idempotency-Key": temporaryId };
    setErr("");
    setSending(true);
    // Clear the composer right away; it is restored if the message cannot be sent.
    const draftState = { input, attachments, references, pickedSkill };
    if (composed) {
      setInput("");
      setAttachments([]);
      setReferences([]);
      setPickedSkill(null);
    }
    try {
      if (!conversationId && !retry) {
        const row = await api<{ id: string }>(`/api/agents/${agent.id}/chat-conversation`, { method: "POST", headers, body: JSON.stringify({ content }) });
        conversationId = row.id;
        if (selection === viewVersion.current) {
          sessionStorage.setItem(selectionKey, row.id);
          localStorage.setItem(`kataku_chat_mode:${user.id}:${orgId}:${row.id}`, mode);
          setActiveConvId(conversationId);
          applyView({});
          setShellApprovals([]);
          setCodingRuns([]);
        }
        setConvs((current) => [{ id: conversationId, mode, status: "active", title: content.slice(0, 60) }, ...current]);
      }
      const temporary = { id: temporaryId, role: "user", content, mode, references: turnReferences, createdAt: new Date().toISOString() };
      if (selection === viewVersion.current) {
        setContinuation(null);
        setMsgs((current) => {
          const at = current.findIndex((message) => message.id === (version.retryMessageId ?? version.editMessageId));
          if (at < 0) return retry ? current : [...current, temporary];
          // A retry keeps the question and drops the old answer; an edit replaces the question.
          if (version.editMessageId) return [...current.slice(0, at), temporary];
          let question = at;
          while (question >= 0 && current[question].role !== "user") question--;
          return current.slice(0, question + 1);
        });
        setAnchorToken((token) => token + 1);
      }
      const result = await api("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          agentId: agent.id, conversationId: conversationId ?? undefined, content, retry,
          retryMessageId: version.retryMessageId, editMessageId: version.editMessageId,
          mode,
          // An edit without new references keeps the ones of the original message.
          references: version.editMessageId ? undefined : turnReferences.map((item) => item.revisionId),
          reasoningEffort: reasoning,
        }),
      });
      if (selection !== viewVersion.current) return;
      if (["queued", "retrying"].includes(result.status) && result.runId && result.conversationId) {
        const queuedRun: CodingRun = {
          id: result.runId,
          status: result.status,
          retryAt: result.retryAt ?? null,
          createdAt: new Date().toISOString(),
        };
        setCodingRuns((current) => current.some((run) => run.id === queuedRun.id) ? current : [...current, queuedRun]);
        setActiveRuns((current) => current.some((run) => run.id === queuedRun.id)
          ? current
          : [...current, { ...queuedRun, conversationId: result.conversationId, agentId: agent.id } as CodingRun]);
      }
      await loadAgentData(result.conversationId ?? result.conversation.id);
    } catch (e: any) {
      if (selection !== viewVersion.current) return;
      setMsgs((current) => current.filter((message) => message.id !== temporaryId));
      if (composed) {
        setInput((current) => current || draftState.input);
        setAttachments((current) => current.length ? current : draftState.attachments);
        setReferences((current) => current.length ? current : draftState.references);
        setPickedSkill((current) => current ?? draftState.pickedSkill);
      }
      if (conversationId && (retry || version.editMessageId)) await refreshThread(conversationId).catch(() => undefined);
      setErr(e.message);
    } finally {
      if (selection === viewVersion.current) setSending(false);
    }
  }

  async function refreshThread(conversationId: string, version = viewVersion.current, signal?: AbortSignal) {
    const [view, approvals, runs] = await Promise.all([
      api(`/api/conversations/${conversationId}/messages`, { signal }),
      api(`/api/conversations/${conversationId}/shell-approvals`, { signal }).catch(() => ({ approvals: [] })),
      api(`/api/conversations/${conversationId}/coding-runs`, { signal }).catch(() => ({ runs: [] })),
    ]);
    if (signal?.aborted || version !== viewVersion.current) return;
    applyView(view);
    setShellApprovals(approvals.approvals ?? []);
    setCodingRuns(runs.runs ?? []);
  }

  /** Switches version or restores a checkpoint. Both only change which messages are active. */
  async function changeThread(action: "branch" | "restore", messageId: string) {
    if (!activeConvId) return;
    setErr("");
    try {
      await api(`/api/conversations/${activeConvId}/${action}`, { method: "POST", body: JSON.stringify({ messageId }) });
      if (currentConversation.current !== activeConvId) return;
      await refreshThread(activeConvId);
      if (action === "restore") setShellNotice("Percakapan dipulihkan. File dan aksi yang sudah dijalankan tidak berubah.");
    } catch (e: any) {
      setErr(e.message);
    }
  }

  function selectThread(id: string | null) {
    threadRequest.current?.abort();
    viewVersion.current++;
    currentConversation.current = id;
    sessionStorage.setItem(selectionKey, id ?? "draft");
    setActiveConvId(id);
    setSending(false);
    setLoadingData(false);
    setErr("");
    setShellNotice("");
    applyView({});
    setCodingRuns([]);
    setShellApprovals([]);
    setReferences([]);
    setAttachments([]);
    setPickedSkill(null);
    setArtifactDialog(null);
    setInput("");
    setProjectPanelOpen(false);
    setMobileTab("chat");
  }

  function startNewChat() {
    setDraftMode(chatMode);
    selectThread(null);
  }

  async function openConversation(conversation: Any) {
    if (conversation.id === currentConversation.current) return;
    selectThread(conversation.id);
    const controller = new AbortController();
    threadRequest.current = controller;
    const version = viewVersion.current;
    setLoadingData(true);
    try {
      await refreshThread(conversation.id, version, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && version === viewVersion.current) setErr((error as Error).message);
    } finally {
      if (version === viewVersion.current) setLoadingData(false);
    }
  }

  async function renameConversation(conversation: Any) {
    const title = editingConvTitle.trim();
    if (!title || savingConvId) return;
    setSavingConvId(conversation.id);
    try {
      const d = await api(`/api/conversations/${conversation.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      setConvs((current) =>
        current.map((item) => (item.id === conversation.id ? { ...item, ...d.conversation } : item)),
      );
      setEditingConvId(null);
      setEditingConvTitle("");
      setShellNotice("Nama percakapan diperbarui.");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingConvId(null);
    }
  }

  async function deleteConversation() {
    if (!deletingConv || deletingConvBusy) return;
    setDeletingConvBusy(true);
    try {
      await api(`/api/conversations/${deletingConv.id}`, { method: "DELETE" });
      const remaining = convs.filter((item) => item.id !== deletingConv.id);
      const wasActive = activeConvId === deletingConv.id;
      setConvs(remaining);
      setDeletingConv(null);
      setShellNotice("Percakapan dihapus.");
      if (wasActive) {
        const next = remaining[0];
        if (next) await openConversation(next);
        else {
          setActiveConvId(null);
          applyView({});
          setShellApprovals([]);
          setCodingRuns([]);
        }
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setDeletingConvBusy(false);
    }
  }

  async function decideShellApproval(approval: Any, decision: "approved" | "rejected") {
    if (decidingId) return;
    setDecidingId(approval.id);
    try {
      const d = await api(`/api/shell-approvals/${approval.id}/decide`, {
        method: "POST",
        body: JSON.stringify({ decision,baseVersion:approval.baseVersion }),
      });
      if (currentConversation.current !== approval.conversationId) return;
      setShellApprovals((p) => p.map((a) => (a.id === approval.id ? d.approval : a)));
      setShellNotice(
        decision === "approved"
          ? "Perintah disetujui. Hasilnya tampil di percakapan."
          : "Perintah ditolak dan tidak dijalankan.",
      );
      await loadAgentData(approval.conversationId);
    } catch (e: any) {
      if (currentConversation.current !== approval.conversationId) return;
      setErr(e.message);
      await loadAgentData(approval.conversationId);
    } finally {
      setDecidingId(null);
    }
  }

  useEffect(() => {
    if (!deletingConv) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deletingConvBusy) setDeletingConv(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [deletingConv, deletingConvBusy]);

  function openSettings(section?: string) {
    triggerRef.current = document.activeElement as HTMLElement | null;
    setSettingsSection(section ?? null);
    setSettingsOpen(true);
  }
  function closeSettings() {
    setSettingsOpen(false);
  }
  useEffect(() => {
    if (!settingsOpen) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const target = settingsSection ? document.getElementById(settingsSection) : null;
    if (target) target.scrollIntoView({ block: "start" });
    const focusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    );
    (target ? dialog : (focusable ?? dialog)).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
      triggerRef.current?.focus?.({ preventScroll: true });
    };
  }, [settingsOpen, settingsSection]);

  const usedBytes = () =>
    attachments.filter((a) => a.status !== "gagal").reduce((n, a) => n + a.bytes, 0) +
    references.reduce((n, artifact) => n + artifact.bytes, 0);

  async function addFiles(files: File[], folderName?: string) {
    if (files.length === 0) return;
    let budget = MAX_TOTAL_BYTES - usedBytes();
    const scope = selectionScope.current;
    const patch = (id: string, change: Partial<Attachment>) =>
      setAttachments((p) => p.map((a) => (a.id === id ? { ...a, ...change } : a)));
    if (folderName) {
      const id = crypto.randomUUID();
      const readable = files.filter(isReadable);
      setAttachments((p) => [
        ...p,
        {
          id,
          kind: "folder",
          name: `${folderName}/`,
          bytes: 0,
          status: "membaca",
          done: 0,
          total: readable.length,
          skipped: files.length - readable.length,
          parts: [],
        },
      ]);
      if (readable.length === 0) {
        patch(id, {
          status: "gagal",
          error: "Tidak ada file teks yang bisa dibaca di folder ini.",
        });
        return;
      }
      const artifacts: Artifact[] = [];
      let bytes = 0;
      let skipped = files.length - readable.length;
      for (const f of readable) {
        if (selectionScope.current !== scope) return;
        if (f.size > MAX_FILE_BYTES || f.size > budget || artifacts.length >= 64) {
          skipped += 1;
        } else {
          try {
            const rel = (f as Any).webkitRelativePath || f.name;
            const uploaded = await uploadArtifact(f, orgId, rel);
            artifacts.push(uploaded);
            bytes += uploaded.bytes;
            budget -= uploaded.bytes;
          } catch {
            skipped += 1;
          }
        }
        patch(id, { done: artifacts.length, bytes, skipped });
      }
      if (artifacts.length === 0)
        patch(id, { status: "gagal", error: "Semua file terlalu besar atau tidak terbaca." });
      else patch(id, { status: "siap", artifacts, bytes, done: artifacts.length, skipped });
      return;
    }
    for (const f of files) {
      if (selectionScope.current !== scope) return;
      const id = crypto.randomUUID();
      const base: Attachment = {
        id,
        kind: "file",
        name: f.name,
        bytes: f.size,
        status: "membaca",
        done: 0,
        total: 1,
        skipped: 0,
        parts: [],
      };
      if (!isReadable(f)) {
        setAttachments((p) => [
          ...p,
          {
            ...base,
            status: "gagal",
            error: `Format belum didukung. Pakai ${TEXT_EXTENSIONS.join(", ")}.`,
          },
        ]);
      } else if (f.size > MAX_FILE_BYTES) {
        setAttachments((p) => [
          ...p,
          { ...base, status: "gagal", error: `Lebih dari ${formatBytes(MAX_FILE_BYTES)}.` },
        ]);
      } else if (f.size > budget) {
        setAttachments((p) => [
          ...p,
          {
            ...base,
            status: "gagal",
            error: `Total lampiran melebihi ${formatBytes(MAX_TOTAL_BYTES)}.`,
          },
        ]);
      } else {
        setAttachments((p) => [...p, base]);
        try {
          const uploaded = await uploadArtifact(f, orgId);
          budget -= uploaded.bytes;
          patch(id, { status: "siap", done: 1, artifacts: [uploaded] });
        } catch (error) {
          patch(id, { status: "gagal", error: (error as Error).message });
        }
      }
    }
  }

  function addRepo(pick: PickedRepo) {
    chooseMode("agent");
    const { fullName, branch, canPush } = pick;
    const instruction = [
      `Repositori GitHub yang dipilih pengguna: ${fullName} (branch ${branch}).`,
      `Panggil workspace_create dengan repositoryUrl "https://github.com/${fullName}.git" dan branch "${branch}". Akses sudah disediakan server, jangan minta token.`,
      canPush
        ? `Setelah mengedit dan menjalankan test, buat commit dengan git_commit. Untuk mengirim ke GitHub, pakai git_push ke branch baru "kataku/<topik>", bukan ke "${branch}". Pengguna harus menyetujui setiap push.`
        : "Pengguna hanya punya akses baca ke repositori ini. Jangan coba push.",
    ].join("\n");
    const key = `github:${fullName}@${branch}`;
    setAttachments((p) => [
      ...p.filter((a) => !(a.kind === "repo" && a.parts[0]?.name === key)),
      {
        id: crypto.randomUUID(),
        kind: "repo",
        name: fullName,
        detail: `branch ${branch}${canPush ? "" : " · hanya baca"}`,
        bytes: 0,
        status: "siap",
        done: 1,
        total: 1,
        skipped: 0,
        parts: [{ name: key, text: instruction }],
      },
    ]);
    setGithubOpen(false);
    textareaRef.current?.focus();
  }

  function closeMenu(restoreFocus = false) {
    setMenuOpen(false);
    if (restoreFocus) plusRef.current?.focus();
  }
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || plusRef.current?.contains(t)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
        plusRef.current?.focus();
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
        );
        if (items.length === 0) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next =
          e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next].focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!shellNotice) return;
    const t = setTimeout(() => setShellNotice(""), 4000);
    return () => clearTimeout(t);
  }, [shellNotice]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "0" && agent && !settingsOpen) {
        e.preventDefault();
        startNewChat();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  const pendingQuestion = codingRuns.find(run => run.status === "waiting_input" && run.canResume &&
    (!run.conversationId || run.conversationId === activeConvId));
  const clarification = pendingQuestion?.events?.slice().reverse().find(event => event.type === "waiting_input")?.clarification;
  const hasRunningRun = codingRuns.some((run) => ACTIVE_STATUSES.includes(run.status));
  const busy = sending || hasRunningRun;
  const draft = !busy || (liveAnswer?.messageId && msgs.some((message) => message.id === liveAnswer.messageId))
    ? "" : liveAnswer?.text ?? "";
  const usage = useMemo(() => latestUsage(codingRuns, live), [codingRuns, live]);

  useEffect(() => {
    if (!activeConvId || (!sending && !hasRunningRun && !decidingId)) return;
    const controller=new AbortController();
    const timer = setInterval(() => {
      api(`/api/conversations/${activeConvId}/coding-runs`,{signal:controller.signal})
        .then(async (d) => {
          const runs = d.runs ?? [];
          // Fetch the reply before ending polling, since cleanup aborts outstanding requests.
          if (!runs.some((run: CodingRun) => ACTIVE_STATUSES.includes(run.status))) {
            const view = await api(`/api/conversations/${activeConvId}/messages`, { signal: controller.signal });
            if (!controller.signal.aborted) applyView(view);
          }
          if (!controller.signal.aborted) setCodingRuns(runs);
        })
        .catch(() => {});
      api(`/api/conversations/${activeConvId}/shell-approvals`,{signal:controller.signal})
        .then((d) => { if (!controller.signal.aborted) setShellApprovals(d.approvals ?? []); })
        .catch(() => {});
    }, 1000);
    return () => {controller.abort();clearInterval(timer)};
  }, [activeConvId, sending, hasRunningRun,decidingId]);
  useEffect(() => {
    if (!activeRuns.some((run) => ["queued", "running", "retrying"].includes(run.status))) return;
    const controller = new AbortController();
    const refresh = () => {
      api("/api/agent-runs/active", { signal: controller.signal })
        .then((result) => setActiveRuns(result.runs ?? []))
        .catch(() => undefined);
    };
    const timer = setInterval(refresh, 2000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [activeRuns]);
  const hasFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const dragHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!agent || !hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!agent || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (agent) addFiles(Array.from(e.dataTransfer.files));
    },
  };

  const activeSkills = skills.filter((skill: Any) => skill.enabled !== false);
  const skillNames = activeSkills.map((s: Any) => String(s.name).toLowerCase());
  const busyReading = attachments.some((a) => a.status === "membaca");
  const readyCount = attachments.filter((a) => a.status === "siap").length;
  const canSend =
    !!agent && !sending && !hasRunningRun && !busyReading && (input.trim().length > 0 || readyCount > 0 || references.length > 0);
  const filteredConvs = convs.filter((c: Any) =>
    (c.title ?? "Percakapan").toLowerCase().includes(convQuery.trim().toLowerCase()),
  );
  const maxProjectPanelWidth = Math.max(
    320,
    viewportWidth - 56 - (sidebarOpen ? sidebarWidth + 12 : 0) - 280 - 12 - 8,
  );
  const visibleProjectPanelWidth = Math.min(projectPanelWidth, maxProjectPanelWidth);
  const agentIndex = agent
    ? Math.max(
        0,
        agents.findIndex((a) => a.id === agent.id),
      ) % 5
    : 0;
  const currentOrg = orgs.find((o) => o.id === orgId);
  const visibleSkills = activeSkills.filter((skill: Any) =>
    `${skill.name} ${skill.description ?? ""} ${skill.instructions}`
      .toLowerCase()
      .includes(skillQuery.toLowerCase()),
  );
  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w: string) => w[0]?.toUpperCase())
      .join("") || "K";
  const suggestions = agent
    ? [
        "Ringkas tiket terbuka saya",
        "Draf laporan mingguan",
        "Riset kompetitor",
        "Buat pesan terjadwal",
      ]
    : [];
  return (
    <div
      className="layout"
      ref={layoutRef}
      data-sidebar-closed={!sidebarOpen || undefined}
      data-mobile-tab={mobileTab}
      data-sidebar-open={sidebarOpen}
      data-project-open={showProject || undefined}
      style={{
        "--rail-width": `${railWidth}px`,
        "--handle-width": `${handleWidth}px`,
        "--sidebar-width": `${sidebarWidth}px`,
        "--project-panel-width": `${visibleProjectPanelWidth}px`,
      } as React.CSSProperties}
    >
      <div className="rail" aria-label="Agent">
        <button
          type="button"
          className="icon-button sidebar-trigger"
          aria-controls="workspace-sidebar"
          aria-expanded={sidebarOpen}
          aria-label={sidebarOpen ? "Tutup sidebar" : "Buka sidebar"}
          title={sidebarOpen ? "Tutup sidebar" : "Buka sidebar"}
          onClick={() => setSidebarOpen(open => !open)}
        >
          <PanelLeft size={20} aria-hidden="true" />
        </button>
        <span className="rail-logo" aria-hidden="true">
          <LogoMark focusable="false" />
        </span>
        <span className="rail-divider" aria-hidden="true" />
        {agents.map((a, i) => (
          <button
            key={a.id}
            type="button"
            className={`rail-agent tone-${i % 5} ${agent?.id === a.id ? "active" : ""}`}
            aria-pressed={agent?.id === a.id}
            aria-label={`Pilih agent ${a.name}`}
            title={a.name}
            onClick={() => {
              setAgent(a);
              setMobileTab("chat");
            }}
          >
            <span className="rail-avatar" aria-hidden="true">
              {initials(a.name)}
            </span>
            {agent?.id === a.id && <span className="rail-dot" aria-hidden="true" />}
          </button>
        ))}
        <span className="rail-divider" aria-hidden="true" />
        <a className="rail-add" href="#agent-baru" aria-label="Buat agent baru">
          <span aria-hidden="true">+</span>
        </a>
        <span className="rail-spacer" aria-hidden="true" />
        <span className="rail-user" aria-hidden="true" title={user.email}>
          {initials(user.name ?? user.email ?? "Kamu")}
        </span>
      </div>
      <aside id="workspace-sidebar" className="sidebar" aria-label="Agent dan organisasi">
        <div className="workspace-head">
          <div className="workspace-texts">
            <strong>{currentOrg ? currentOrg.name : "Organisasi Saya"}</strong>
            <span>Organisasi · {currentOrg ? currentOrg.role : "memuat"}</span>
          </div>
          <button
            type="button"
            className="workspace-switch"
            aria-label="Buka pengaturan organisasi"
            onClick={() => openSettings()}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          className="new-chat"
          disabled={!agent}
          onClick={startNewChat}
        >
          <Plus size={16} aria-hidden="true" /> Chat baru
          <span className="new-chat-keys" aria-hidden="true">
            <kbd>⌘</kbd>
            <kbd>0</kbd>
          </span>
        </button>
        <nav className="ws-nav" aria-label="Ruang kerja">
          <button
            type="button"
            className="ws-nav-item active"
            aria-current="page"
            onClick={() => setMobileTab("chat")}
          >
            <MessageCircle size={16} aria-hidden="true" />
            Chat
          </button>
          <button
            type="button"
            className="ws-nav-item"
            aria-expanded={manageOpen}
            aria-controls="kelola-ruang-kerja"
            onClick={() => {
              setManageOpen((o) => !o);
              setMobileTab("agents");
            }}
          >
            <Users size={16} aria-hidden="true" />
            Agent
          </button>
          <button
            type="button"
            className="ws-nav-item"
            onClick={() => openSettings("pengaturan-terjadwal")}
          >
            <History size={16} aria-hidden="true" />
            Terjadwal
          </button>
          <button type="button" className="ws-nav-item" onClick={() => openSettings()}>
            <Settings2 size={16} aria-hidden="true" />
            Atur agent
          </button>
          <button type="button" className="ws-nav-item" onClick={onDocs}>
            <BookOpen size={16} aria-hidden="true" />
            Dokumentasi
          </button>
        </nav>
        <details
          className="sidebar-manage"
          id="kelola-ruang-kerja"
          open={manageOpen}
          onToggle={(e) => setManageOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>Kelola ruang kerja</summary>
          <p className="user-line">{user.email}</p>
          <p className="side-label" id="org-label">
            Organisasi
          </p>
          <label>
            <span className="muted">Ruang kerja aktif</span>
            <select
              aria-labelledby="org-label"
              value={orgId}
              onChange={(e) => {
                setOrg(e.target.value);
                setAgent(null);
              }}
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.role})
                </option>
              ))}
            </select>
          </label>
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newOrgName.trim()) return;
              await api("/api/organizations", {
                method: "POST",
                body: JSON.stringify({ name: newOrgName.trim() }),
              });
              setNewOrgName("");
              loadOrgs();
            }}
          >
            <input
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              placeholder="Nama organisasi baru"
              aria-label="Nama organisasi baru"
            />
            <button type="submit" className="small">
              Buat
            </button>
          </form>
          {orgs.length === 0 && (
            <p className="empty-note">
              Belum ada organisasi. Organisasi dibuat lagi saat diperlukan.
            </p>
          )}
          <p className="side-label">Agent kamu</p>
          <div className="col">
            {agents.length === 0 && (
              <p className="empty-note">
                Belum ada agent. Beri nama di bawah, lalu atur identitasnya di panel Pengaturan.
              </p>
            )}
            {agents.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`item agent-item ${agent?.id === a.id ? "active" : ""}`}
                aria-pressed={agent?.id === a.id}
                onClick={() => {
                  setAgent(a);
                  setMobileTab("chat");
                }}
              >
                <span className="monogram" aria-hidden="true">
                  {a.name
                    .split(/\s+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((w: string) => w[0]?.toUpperCase())
                    .join("") || "K"}
                </span>
                <span className="agent-meta">
                  {a.name}
                  <div className="muted">
                    {a.modelConfig.providerName || "Custom"}/
                    {a.modelConfig.model || "model belum diisi"}
                  </div>
                </span>
              </button>
            ))}
          </div>
          <form
            className="row"
            id="agent-baru"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newAgentName.trim()) return;
              const d = await api("/api/agents", {
                method: "POST",
                body: JSON.stringify({ name: newAgentName.trim() }),
              });
              setNewAgentName("");
              setAgent(d.agent);
              loadAgents();
            }}
          >
            <input
              value={newAgentName}
              onChange={(e) => setNewAgentName(e.target.value)}
              placeholder="Nama agent baru"
              aria-label="Nama agent baru"
            />
            <button type="submit" className="small">
              Buat
            </button>
          </form>
        </details>
        <section className="conv-section" aria-labelledby="conv-label">
          <div className="conv-head">
            <h2 className="side-label" id="conv-label">
              Percakapan terakhir
            </h2>
            <button
              type="button"
              className="icon-button"
              aria-label={convSearchOpen ? "Tutup pencarian percakapan" : "Cari percakapan"}
              aria-expanded={convSearchOpen}
              disabled={convs.length === 0}
              onClick={() => {
                setConvSearchOpen((o) => !o);
                setConvQuery("");
              }}
            >
              <Search size={15} aria-hidden="true" />
            </button>
          </div>
          {convSearchOpen && (
            <input
              className="conv-search"
              type="search"
              value={convQuery}
              autoFocus
              onChange={(e) => setConvQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setConvSearchOpen(false);
                  setConvQuery("");
                }
              }}
              placeholder="Cari judul percakapan"
              aria-label="Cari judul percakapan"
            />
          )}
          {loadingData && convs.length === 0 ? (
            <p className="conv-note" role="status">
              Memuat percakapan...
            </p>
          ) : convs.length === 0 ? (
            <p className="conv-note">
              Belum ada percakapan. Kirim pesan pertama ke {agent ? agent.name : "agent"}.
            </p>
          ) : filteredConvs.length === 0 ? (
            <p className="conv-note" role="status">
              Tidak ada judul yang cocok dengan “{convQuery}”.
            </p>
          ) : (
            <ul className="conv-list">
              {filteredConvs.slice(0, convQuery ? 50 : 10).map((c: Any) => {
                const title = c.title ?? "Percakapan";
                const isEditing = editingConvId === c.id;
                const hasActiveRun = activeRuns.some((run) => run.conversationId === c.id);
                return (
                  <li key={c.id} className="conv-row">
                    {isEditing ? (
                      <form
                        className="conv-rename"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void renameConversation(c);
                        }}
                      >
                        <label className="visually-hidden" htmlFor={`rename-${c.id}`}>
                          Nama percakapan
                        </label>
                        <input
                          id={`rename-${c.id}`}
                          value={editingConvTitle}
                          autoFocus
                          maxLength={120}
                          onChange={(e) => setEditingConvTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              setEditingConvId(null);
                              setEditingConvTitle("");
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="icon-button conv-action"
                          aria-label={`Simpan nama percakapan ${title}`}
                          disabled={!editingConvTitle.trim() || savingConvId === c.id}
                        >
                          <Check size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-button conv-action"
                          aria-label="Batalkan ganti nama percakapan"
                          disabled={savingConvId === c.id}
                          onClick={() => {
                            setEditingConvId(null);
                            setEditingConvTitle("");
                          }}
                        >
                          <X size={15} aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="conv-item"
                          aria-current={c.id === activeConvId ? "true" : undefined}
                          onClick={async () => {
                            try {
                              await openConversation(c);
                            } catch (e: any) {
                              setErr(e.message);
                            }
                          }}
                        >
                          <span className={`conv-avatar tone-${agentIndex}`} aria-hidden="true">
                            {agent ? initials(agent.name) : "K"}
                          </span>
                          <span className="conv-title">{title}</span>
                          {hasActiveRun && <span className="conv-run-status">aktif</span>}
                          {c.status !== "active" && (
                            <span className="visually-hidden">(diarsipkan)</span>
                          )}
                        </button>
                        <span className="conv-actions">
                          <button
                            type="button"
                            className="icon-button conv-action"
                            aria-label={`Ganti nama percakapan ${title}`}
                            onClick={() => {
                              setEditingConvId(c.id);
                              setEditingConvTitle(title);
                            }}
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-button conv-action conv-action-danger"
                            aria-label={`Hapus percakapan ${title}`}
                            onClick={() => setDeletingConv(c)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </span>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <div className="sidebar-foot">
          <div className="sidebar-user">
            <span className="rail-user" aria-hidden="true">
              {initials(user.name ?? user.email ?? "Kamu")}
            </span>
            <span className="sidebar-user-texts">
              <strong>{user.name ?? "Nama kamu"}</strong>
              <span>{currentOrg ? currentOrg.role : "Owner"}</span>
            </span>
            <button
              type="button"
              className="ghost small sidebar-logout"
              onClick={async () => {
                try {
                  await api("/api/auth/logout", { method: "POST" });
                  onLogout();
                } catch (e: any) {
                  setErr(e.message);
                }
              }}
            >
              <LogOut size={14} aria-hidden="true" />
              Keluar
            </button>
          </div>
        </div>
      </aside>
      <PanelResizeHandle
        label="Ubah lebar navigasi"
        edge="left"
        value={sidebarWidth}
        min={200}
        max={360}
        onChange={setSidebarWidth}
      />

      <main
        className="chat"
        inert={chatCovered}
        data-empty={msgs.length === 0 ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        {...dragHandlers}
      >
        <header>
          <p className="chat-top-hint">
            {agent && <strong>{agent.name}</strong>}
            <span>{project ? project.stack.label : standaloneId ? "Proyek standalone" : "Percakapan yang sama di dashboard dan Telegram"}</span>
          </p>
          <div className="chat-actions">
            {!project&&hasPatch&&!standaloneId&&(!previewEvent||previewEvent.payload.message)&&<button className="ghost small" disabled={recovering} onClick={recoverPreview}>{recovering?"Memulihkan…":"Pulihkan preview"}</button>}
            {project && (
              <button ref={projectButton} type="button" className="ghost small"
                aria-expanded={showProject} aria-controls={showProject ? "coding-project-panel" : undefined}
                onClick={() => setProjectPanelOpen((open) => !open)}>{standaloneId?'Proyek':'Preview'}</button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="Bagikan percakapan"
              title="Bagikan percakapan"
              onClick={async () => {
                try {
                  if (navigator.share)
                    await navigator.share({ title: agent?.name, text: msgs.at(-1)?.content });
                  else await navigator.clipboard.writeText(location.href);
                } catch (e: any) {
                  if (e?.name !== "AbortError") setErr("Gagal membagikan percakapan.");
                }
              }}
            >
              <Share2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Salin tautan percakapan"
              title="Salin tautan percakapan"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(location.href);
                  setShellNotice("Tautan percakapan disalin.");
                } catch {
                  setErr("Gagal menyalin tautan percakapan.");
                }
              }}
            >
              <Copy size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Buka pengaturan agent"
              title="Buka pengaturan agent"
              onClick={() => openSettings()}
            >
              <Ellipsis size={15} aria-hidden="true" />
            </button>
          </div>
        </header>
        {(err || shellNotice) && (
          <div className={`chat-banner ${err ? "is-error" : ""}`} role={err ? "alert" : "status"}>
            {err ? (
              <CircleAlert size={16} aria-hidden="true" />
            ) : (
              <Check size={16} aria-hidden="true" />
            )}
            <span>{err || shellNotice}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Tutup pemberitahuan"
              onClick={() => {
                setErr("");
                setShellNotice("");
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}
        <div
          className="drop-zone"
          aria-hidden={!dragging}
          data-visible={dragging ? "true" : undefined}
        >
          <span className="drop-icon">
            <CloudUpload size={22} aria-hidden="true" />
          </span>
          <strong>Lepaskan file di sini</strong>
          <span>
            {TEXT_EXTENSIONS.map((x) => x.toUpperCase()).join(" · ")} · maks{" "}
            {formatBytes(MAX_FILE_BYTES)} per file. Untuk folder, pakai menu +.
          </span>
        </div>
        <MessageScroller conversation={activeConvId} anchorToken={anchorToken} busy={busy}>
          {msgs.length === 0 && loadingData && agent && (
            <p className="loading-note" role="status">
              Memuat percakapan {agent.name}...
            </p>
          )}
          {msgs.length === 0 && !(loadingData && agent) && (
            <div className="empty">
              {agent ? (
                <>
                  <span className="empty-avatar" aria-hidden="true">
                    {initials(agent.name)}
                  </span>
                  <strong>
                    Mau <em>{agent.name}</em> kerjakan apa?
                  </strong>
                  <p className="empty-sub">
                    Agent ini punya prompt, tools, skills, dan memory sendiri.
                  </p>
                </>
              ) : (
                <>
                  <strong>Buat agent pertamamu</strong>
                  <p className="empty-sub">
                    Beri nama agent dari sidebar, pasang kunci API di Pengaturan, lalu mulai chat di
                    sini.
                  </p>
                </>
              )}
            </div>
          )}
          <span className="visually-hidden" role="status">
            {shellNotice}
          </span>
          {agent && (
            <ChatThread
              key={activeConvId ?? "baru"}
              orgId={orgId}
              agent={{
                name: agent.name,
                initials: initials(agent.name),
                tone: agentIndex,
                modelNote: agent.modelConfig.model
                  ? `${agent.modelConfig.providerName || "Custom"} · model kamu (BYOK)`
                  : "model belum diisi",
              }}
              messages={msgs}
              runs={codingRuns}
              approvals={shellApprovals}
              live={live}
              skillNames={skillNames}
              draft={draft}
              sending={sending}
              busy={busy}
              decidingId={decidingId}
              runActionId={runActionId}
              continuation={continuation}
              onDecide={decideShellApproval}
              onResume={resumeRun}
              onAnswerClarification={(run, answer) => void resumeRun(run, answer)}
              onSkipClarification={(run) => void skipClarification(run)}
              onStopCommand={stopCommand}
              onOpenArtifact={openArtifact}
              onRetry={(messageId) => void send(undefined, { retryMessageId: messageId })}
              onEdit={(messageId, content, mode) => void send(content, { editMessageId: messageId, mode })}
              onRestore={(messageId) => void changeThread("restore", messageId)}
              onSelectVersion={(messageId) => void changeThread("branch", messageId)}
            />
          )}
          {previewEvent?.kind==="preview.building"&&<p role="status">Menyiapkan preview…</p>}
          {previewEvent?.kind==="preview.unavailable"&&<p className="ai-note">Workspace ini tidak memiliki index.html di folder utama.</p>}
          {previewEvent?.payload.message&&<p role="alert">{previewEvent.payload.message}</p>}
        </MessageScroller>
        <div className="composer-wrap">
          {pendingQuestion && (
            <QuestionForm
              key={pendingQuestion.id}
              question={clarification?.question ?? msgs.find(m => m.id === pendingQuestion.assistantMessageId)?.content ?? "Apa yang perlu saya ketahui untuk melanjutkan?"}
              options={clarification?.options ?? []}
              busy={runActionId !== null}
              answer={text => void resumeRun(pendingQuestion, text)}
            />
          )}
          <div className="composer-anchor">
            {menuOpen && agent && (
              <div className="tools-menu" role="menu" aria-label="Tambah ke pesan" ref={menuRef}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    openArtifact("picker", plusRef.current);
                  }}
                >
                  <Paperclip size={16} aria-hidden="true" />
                  <span>Artifact</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    folderInputRef.current?.click();
                  }}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  <span>Unggah folder</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    setSkillsOpen(false);
                    setGithubOpen(true);
                  }}
                >
                  <GithubMark />
                  <span>Tambah dari GitHub</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    setGithubOpen(false);
                    setSkillsOpen(true);
                  }}
                >
                  <ScrollText size={16} aria-hidden="true" />
                  <span>Skills</span>
                  <em>{skills.length}</em>
                </button>
              </div>
            )}
            {githubOpen && agent && (
              <GithubPanel
                codingEnabled={Boolean(agent.modelConfig?.codingTools)}
                onPick={addRepo}
                onClose={() => {
                  setGithubOpen(false);
                  plusRef.current?.focus();
                }}
                onEnableCoding={() => {
                  setGithubOpen(false);
                  openSettings("pengaturan-agent");
                }}
              />
            )}
            {skillsOpen && agent && (
              <section
                id="skills-panel"
                className="skills-panel"
                aria-label="Skills untuk pesan ini"
              >
                <div className="skills-panel-head">
                  <strong>Skills untuk pesan ini</strong>
                  <span>{pickedSkill ? "1 dipilih" : `${skills.length} terpasang`}</span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Tutup daftar skills"
                    onClick={() => setSkillsOpen(false)}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
                <label className="skill-search">
                  <span className="visually-hidden">Cari skill</span>
                  <Search size={14} aria-hidden="true" />
                  <input
                    value={skillQuery}
                    onChange={(e) => setSkillQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setSkillsOpen(false);
                    }}
                    placeholder="Cari skill, misalnya spreadsheet"
                    autoFocus
                  />
                </label>
                <div className="skill-list">
                  {skills.length === 0 ? (
                    <p className="empty-note">
                      Belum ada skill terpasang. Tambahkan lewat Kelola skills.
                    </p>
                  ) : visibleSkills.length === 0 ? (
                    <p className="empty-note">Tidak ada skill yang cocok dengan “{skillQuery}”.</p>
                  ) : (
                    visibleSkills.map((skill: Any) => {
                      const on = pickedSkill === skill.name;
                      return (
                        <button
                          type="button"
                          className="skill-row"
                          key={skill.id}
                          aria-pressed={on}
                          onClick={() => setPickedSkill(on ? null : skill.name)}
                        >
                          <span className="skill-icon" aria-hidden="true">
                            <ScrollText size={16} />
                          </span>
                          <span className="skill-text">
                            <strong>{skill.name}</strong>
                            <span>{skill.description || skill.instructions}</span>
                          </span>
                          <span className="skill-state" aria-hidden="true">
                            {on ? <Check size={16} /> : <Plus size={16} />}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="skills-panel-foot">
                  <span>Skill yang dipilih berlaku untuk pesan berikutnya.</span>
                  <button type="button" onClick={() => openSettings("pengaturan-agent")}>
                    Kelola skills
                  </button>
                </div>
              </section>
            )}
            <PromptInput
              textareaRef={textareaRef}
              value={input}
              onChange={(value, caret) => {
                const before = value.slice(0, caret - 1);
                if (value.length === input.length + 1 && value[caret - 1] === "@" && (!before || /\s$/.test(before))) {
                  setInput(before + value.slice(caret));
                  openArtifact("picker", textareaRef.current);
                } else setInput(value);
              }}
              onSubmit={() => { if (!pendingQuestion) void send(); }}
              onPasteFiles={agent ? (files) => void addFiles(files) : undefined}
              placeholder={pendingQuestion ? "Tulis tindak lanjut..." : agent ? `Tulis pesan ke ${agent.name}...` : "Buat atau pilih agent dulu"}
              disabled={!agent}
              busy={busy}
              onStop={() => void stopAgent()}
              canSend={canSend && !pendingQuestion}
              sendLabel={busyReading ? "Menunggu lampiran dibaca" : "Kirim pesan"}
              status={usage && <Context usage={usage} />}
              attachments={(attachments.length > 0 || pickedSkill || references.length > 0) && (
                <ul className="ai-attachments" aria-label="Konteks pesan ini">
                  {references.map((artifact) => (
                    <AttachmentChip
                      key={artifact.revisionId}
                      icon={<FileText size={16} />}
                      name={artifact.name}
                      meta={`Versi ${artifact.version}`}
                      onOpen={() => openArtifact(artifact)}
                      removeLabel={`Lepas ${artifact.name} versi ${artifact.version}`}
                      onRemove={() => setReferences((current) => current.filter((item) => item.revisionId !== artifact.revisionId))}
                    />
                  ))}
                  {attachments.map((a) => (
                    <AttachmentChip
                      key={a.id}
                      icon={a.kind === "repo" ? <GithubMark /> : a.kind === "folder" ? <Folder size={16} /> : <FileText size={16} />}
                      name={a.name}
                      state={a.status === "membaca" ? "loading" : a.status === "gagal" ? "failed" : "ready"}
                      meta={
                        a.status === "gagal"
                          ? (a.error ?? "Gagal dibaca")
                          : a.status === "membaca"
                            ? a.kind === "folder" ? `Membaca ${a.done} dari ${a.total} file` : "Membaca..."
                            : a.kind === "repo"
                              ? a.detail
                              : a.kind === "folder"
                                ? `${a.done} file · ${formatBytes(a.bytes)} · siap${a.skipped ? ` · ${a.skipped} dilewati` : ""}`
                                : `${formatBytes(a.bytes)} · siap`
                      }
                      progress={a.kind === "folder" ? Math.round((a.done / Math.max(a.total, 1)) * 100) : undefined}
                      removeLabel={`Hapus lampiran ${a.name}`}
                      onRemove={() => setAttachments((p) => p.filter((x) => x.id !== a.id))}
                    />
                  ))}
                  {pickedSkill && (
                    <AttachmentChip
                      icon={<ScrollText size={16} />}
                      name={pickedSkill}
                      meta="Skill untuk pesan ini"
                      removeLabel={`Lepas skill ${pickedSkill}`}
                      onRemove={() => setPickedSkill(null)}
                    />
                  )}
                </ul>
              )}
              tools={
                <>
                  <button
                    type="button"
                    ref={plusRef}
                    className="ai-add"
                    disabled={!agent}
                    aria-label="Tambah lampiran"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((o) => !o)}
                  >
                    <Plus size={18} aria-hidden="true" />
                  </button>
                  <ModelSelector
                    key={agent?.id ?? "no-agent"}
                    agent={agent}
                    onSaved={(a: Any) => {
                      setAgent(a);
                      loadAgents();
                    }}
                    onOpenSettings={() => openSettings("pengaturan-agent")}
                  />
                  <label className="ai-choice">
                    <span className="visually-hidden">Mode chat</span>
                    <select value={chatMode} disabled={!agent || sending} onChange={(event) => chooseMode(event.target.value as ChatMode)}>
                      <option value="plan">Plan</option>
                      <option value="agent">Agent</option>
                    </select>
                  </label>
                  {reasoningOptions.length > 1 && (
                    <label className="ai-choice">
                      <span className="visually-hidden">Reasoning</span>
                      <select value={reasoningOptions.includes(reasoning) ? reasoning : "auto"} disabled={!agent || sending} onChange={(event) => setReasoning(event.target.value as ReasoningEffort)}>
                        {reasoningOptions.map((value) => <option key={value} value={value}>Reasoning: {reasoningLabels[value].toLowerCase()}</option>)}
                      </select>
                    </label>
                  )}
                </>
              }
            />
            <input
              ref={folderInputRef}
              type="file"
              hidden
              tabIndex={-1}
              {...({ webkitdirectory: "", directory: "" } as Any)}
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                const first = (list[0] as Any)?.webkitRelativePath as string | undefined;
                addFiles(list, first ? first.split("/")[0] : "folder");
                e.target.value = "";
              }}
            />
          </div>
          {msgs.length === 0 && agent && !loadingData && (
            <div className="suggestions" aria-label="Contoh permintaan">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="suggestion"
                  onClick={() => void send(s)}
                >
                  <MessageCircle size={16} aria-hidden="true" />
                  <span>{s}</span>
                </button>
              ))}
            </div>
          )}
          <p className="composer-hint">
            {chatMode === "plan" ? "Bahas ide atau simpan PRD. Ketik @ untuk memilih artifact." : "Kerjakan proyek atau file. Ketik @ untuk memilih artifact."}
          </p>
        </div>
      </main>
      {artifactDialog && <ArtifactDialog
        key={artifactDialog === "picker" ? "picker" : artifactDialog.revisionId}
        orgId={orgId}
        selected={[...references, ...attachments.flatMap((item) => item.artifacts ?? [])]}
        revision={artifactDialog === "picker" ? undefined : artifactDialog}
        onClose={closeArtifact}
        onPick={selectArtifacts}
      />}
      {showProject && project && (
        <>
          <PanelResizeHandle
            label="Ubah lebar panel proyek"
            edge="right"
            value={visibleProjectPanelWidth}
            min={320}
            max={projectMax}
            onChange={width => setRequestedWidth(width === projectMax ? "max" : width)}
          />
          <ProjectPanel events={live} key={project.id} project={project} orgId={orgId} sending={sending} close={() => {
            setProjectPanelOpen(false);
            requestAnimationFrame(() => projectButton.current?.focus());
          }} />
        </>
      )}

      {deletingConv && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deletingConvBusy) setDeletingConv(null);
          }}
        >
          <section
            className="settings confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-conv-title"
            aria-describedby="delete-conv-desc"
          >
            <h2 id="delete-conv-title">Hapus percakapan ini?</h2>
            <p id="delete-conv-desc">
              Percakapan “{deletingConv.title ?? "Percakapan"}” dan semua pesannya akan dihapus
              permanen. Tindakan ini tidak bisa dibatalkan.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="ghost"
                disabled={deletingConvBusy}
                autoFocus
                onClick={() => setDeletingConv(null)}
              >
                Batal
              </button>
              <button
                type="button"
                className="danger"
                disabled={deletingConvBusy}
                onClick={() => void deleteConversation()}
              >
                {deletingConvBusy ? "Menghapus..." : "Hapus percakapan"}
              </button>
            </div>
          </section>
        </div>
      )}

      {settingsOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeSettings();
          }}
        >
          <section
            ref={dialogRef}
            className="settings settings-modal"
            id="pengaturan-agent"
            role="dialog"
            aria-modal="true"
            aria-label="Pengaturan agent dan organisasi"
            tabIndex={-1}
          >
            <div className="settings-head">
              <div>
                <strong>Pengaturan</strong>
                <div className="chat-sub">
                  {currentOrg
                    ? `${currentOrg.name}. Peranmu: ${currentOrg.role}.`
                    : "Pilih organisasi."}
                </div>
              </div>
              <button
                type="button"
                className="ghost small settings-close"
                onClick={closeSettings}
                aria-label="Tutup pengaturan"
              >
                Tutup
              </button>
            </div>
            <section>
              <h3>Anggota organisasi</h3>
              <div className="col">
                {members.length === 0 && (
                  <p className="empty-note">Belum ada anggota yang dimuat.</p>
                )}
                {members.map((m) => (
                  <div key={m.id} className="item">
                    {m.email} <span className="chip">{m.role}</span>
                  </div>
                ))}
              </div>
            </section>
            {currentOrg?.role === "owner" && (
              <section>
                <h3>Undang anggota</h3>
                <InviteBox orgId={orgId} invites={invites} refresh={() => loadOrgs()} />
              </section>
            )}

            {agent ? (
              <>
                <section>
                  <h3>Identitas agent</h3>
                  <AgentForm
                    agent={agent}
                    onSaved={(a: Agent) => {
                      setAgent(a);
                      loadAgents();
                    }}
                    onDelete={async () => {
                      if (confirm("Hapus agent ini?")) {
                        await api(`/api/agents/${agent.id}`, { method: "DELETE" });
                        setAgent(null);
                        loadAgents();
                      }
                    }}
                  />
                </section>
                <section>
                  <h3>Agent coding</h3>
                  <p className="muted">
                    Izinkan agent membuat perubahan di workspace Daytona, menjalankan verifikasi,
                    dan menampilkan diff. Perintah berisiko tetap membutuhkan persetujuanmu.
                  </p>
                  <CodingToolsToggle
                    agent={agent}
                    onSaved={(a: Agent) => {
                      setAgent(a);
                      loadAgents();
                    }}
                  />
                </section>
                <section>
                  <h3>Kualitas agent</h3>
                  <AgentQualitySettings key={agent.id} agentId={agent.id} />
                </section>
                <section>
                  <h3>Provider model custom</h3>
                  <p className="muted">
                    Pakai endpoint yang kompatibel dengan format chat OpenAI. Isi nama provider, ID
                    model, URL dasar, dan kunci API milikmu.
                  </p>
                  <ProviderForm
                    agent={agent}
                    onSaved={(a: Agent) => {
                      setAgent(a);
                      loadAgents();
                    }}
                  />
                </section>
                <section>
                  <h3>Skills</h3>
                  <p className="muted">
                    Skill adalah instruksi alur kerja. Agent memakai skill yang aktif saat pesan
                    cocok dengan deskripsinya, atau saat dipanggil dengan /skill nama-skill. Kamu
                    juga bisa meminta agent memasang skill baru langsung dari percakapan.
                  </p>
                  <div className="col">
                    {skills.length === 0 && (
                      <p className="empty-note">Belum ada skill untuk agent ini.</p>
                    )}
                    {skills.map((s: Any) => (
                      <SkillItem
                        key={s.id}
                        skill={s}
                        agentId={agent.id}
                        refresh={loadAgentData}
                      />
                    ))}
                  </div>
                  <SkillForm agentId={agent.id} refresh={loadAgentData} />
                </section>
                <section>
                  <h3>Memory</h3>
                  <p className="muted">
                    Catatan penting untuk agent ini. Memory yang dipin selalu masuk ke prompt;
                    sisanya dipangkas agar ringkas dan bisa dicari agent lewat tool search_memory.
                  </p>
                  <div className="col">
                    {memory.length === 0 && (
                      <p className="empty-note">Belum ada catatan memory untuk agent ini.</p>
                    )}
                    {memory.map((m: Any) => (
                      <MemoryItem
                        key={m.id}
                        entry={m}
                        agentId={agent.id}
                        refresh={loadAgentData}
                      />
                    ))}
                  </div>
                  <MemoryForm agentId={agent.id} refresh={loadAgentData} />
                </section>
                <section>
                  <h3>Koneksi eksternal (API dan MCP)</h3>
                  <p className="muted">
                    Aplikasi lain dapat membaca, mencari, menambah, dan menghapus memory agent ini
                    lewat REST API atau MCP dengan API key per agent. Key hanya tampil sekali saat
                    dibuat, jadi simpan di tempat aman. Cabut key yang tidak dipakai lagi.
                  </p>
                  <ApiKeysPanel agentId={agent.id} agentName={agent.name} />
                </section>
                <section id="pengaturan-terjadwal">
                  <h3>Tugas terjadwal</h3>
                  <div className="col">
                    {tasks.length === 0 && (
                      <p className="empty-note">Belum ada tugas terjadwal untuk agent ini.</p>
                    )}
                    {tasks.map((t: Any) => (
                      <div key={t.id} className="item">
                        {t.prompt}
                        <div className="muted">
                          {t.schedule} · berikutnya: {t.next_run_at ?? "-"}
                        </div>
                      </div>
                    ))}
                  </div>
                  <TaskForm agentId={agent.id} refresh={loadAgentData} />
                </section>
                <section>
                  <h3>Telegram channel</h3>
                  <p className="muted">
                    Satu bot untuk satu agent. Buat bot lewat @BotFather, lalu tempel tokennya.
                    Webhook membutuhkan PUBLIC_URL yang bisa diakses publik.
                  </p>
                  <TelegramForm agentId={agent.id} channels={channels} refresh={loadAgentData} />
                  <h4>Pengguna channel (wajib punya akun)</h4>
                  <LinkForm channels={channels} refresh={loadAgentData} />
                  <div className="col">
                    {channelUsers.length === 0 && (
                      <p className="empty-note">Belum ada pengguna channel untuk agent ini.</p>
                    )}
                    {channelUsers.map((cu) => (
                      <div key={cu.id} className="item channel-user">
                        <div>
                          <span className={`status-dot ${cu.status}`} aria-hidden="true" />
                          {cu.email} · TG {cu.externalUserId}{" "}
                          <span className="chip">
                            {cu.role}/{cu.status}
                          </span>
                        </div>
                        <div className="row">
                          {cu.status === "pending" && (
                            <button
                              type="button"
                              className="small"
                              onClick={async () => {
                                await api(`/api/channels/${cu.channelId}/users/${cu.id}/approve`, {
                                  method: "POST",
                                });
                                loadAgentData();
                              }}
                            >
                              Approve pairing
                            </button>
                          )}
                          {cu.status !== "revoked" && (
                            <button
                              type="button"
                              className="danger small"
                              onClick={async () => {
                                await api(`/api/channels/${cu.channelId}/users/${cu.id}/revoke`, {
                                  method: "POST",
                                });
                                loadAgentData();
                              }}
                            >
                              Cabut izin
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            ) : (
              <section>
                <h3>Identitas agent</h3>
                <p className="empty-note">Pilih agent dari sidebar untuk mengatur identitasnya.</p>
              </section>
            )}
          </section>
        </div>
      )}
      <nav className="mobile-tabs" aria-label="Panel dashboard">
        {(
          [
            ["agents", "Agent"],
            ["chat", "Chat"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-selected={mobileTab === key}
            onClick={() => setMobileTab(key)}
          >
            {label}
          </button>
        ))}
        <button type="button" aria-selected={settingsOpen} onClick={() => openSettings()}>
          Pengaturan
        </button>
      </nav>
    </div>
  );
}

function InviteBox({ orgId, invites, refresh }: Any) {
  const [email, setEmail] = useState("");
  const [err, setErr] = useState("");
  return (
    <form
      className="col"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr("");
        try {
          await api(`/api/organizations/${orgId}/invitations`, {
            method: "POST",
            body: JSON.stringify({ email }),
          });
          setEmail("");
          refresh();
        } catch (e: any) {
          setErr(e.message);
        }
      }}
    >
      <label>
        Undang anggota lewat email (berlaku 1 hari)
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="member@example.com"
        />
      </label>
      <button type="submit">Kirim undangan</button>
      {err && <div className="error">{err}</div>}
      {invites.map((i: Any) => (
        <div key={i.id} className="item">
          {i.email} <span className="chip">{i.status}</span>
          {i.status === "pending" && (
            <button
              className="danger"
              onClick={async () => {
                await api(`/api/organizations/${orgId}/invitations/${i.id}`, { method: "DELETE" });
                refresh();
              }}
            >
              Hapus
            </button>
          )}
        </div>
      ))}
    </form>
  );
}
function AgentForm({ agent, onSaved, onDelete }: Any) {
  const [name, setName] = useState(agent.name);
  const [prompt, setPrompt] = useState(agent.systemPrompt);
  useEffect(() => {
    setName(agent.name);
    setPrompt(agent.systemPrompt);
  }, [agent]);
  return (
    <div className="col">
      <label>
        Nama
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Prompt sistem
        <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <div className="row">
        <button
          onClick={async () => {
            const d = await api(`/api/agents/${agent.id}`, {
              method: "PATCH",
              body: JSON.stringify({ name, systemPrompt: prompt }),
            });
            onSaved(d.agent);
          }}
        >
          Simpan
        </button>
        <button className="danger" onClick={onDelete}>
          Hapus
        </button>
      </div>
    </div>
  );
}
function CodingToolsToggle({ agent, onSaved }: Any) {
  const [enabled, setEnabled] = useState(Boolean(agent.modelConfig.codingTools));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    setEnabled(Boolean(agent.modelConfig.codingTools));
    setErr("");
  }, [agent]);
  return (
    <div className="col">
      <label className="check-row">
        <input
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={async (e) => {
            const next = e.target.checked;
            setEnabled(next);
            setSaving(true);
            setErr("");
            try {
              const d = await api(`/api/agents/${agent.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                  modelConfig: { ...agent.modelConfig, codingTools: next },
                }),
              });
              onSaved(d.agent);
            } catch (e) {
              setEnabled(!next);
              setErr(e instanceof Error ? e.message : "Gagal menyimpan status coding agent.");
            } finally {
              setSaving(false);
            }
          }}
        />
        <span>
          <strong>{enabled ? "Coding agent aktif" : "Coding agent nonaktif"}</strong>
          <small className="muted">
            {enabled
              ? " Agent dapat bekerja di workspace terisolasi."
              : " Agent hanya memakai tools percakapan biasa."}
          </small>
        </span>
      </label>
      {err && (
        <span className="error" role="alert">
          {err}
        </span>
      )}
    </div>
  );
}
function ProviderForm({ agent, onSaved }: Any) {
  const [providerName, setProviderName] = useState(agent.modelConfig.providerName ?? "");
  const [model, setModel] = useState(agent.modelConfig.model ?? "");
  const [baseUrl, setBaseUrl] = useState(agent.modelConfig.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    setProviderName(agent.modelConfig.providerName ?? "");
    setModel(agent.modelConfig.model ?? "");
    setBaseUrl(agent.modelConfig.baseUrl ?? "");
    setApiKey("");
    setMsg("");
    setErr("");
  }, [agent]);
  return (
    <div className="col">
      <label>
        Nama provider
        <input
          value={providerName}
          onChange={(e) => setProviderName(e.target.value)}
          placeholder="Contoh: Provider Saya"
        />
      </label>
      <label>
        ID model
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="Contoh: llama-3.3-70b"
        />
      </label>
      <label>
        URL provider
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.contoh.com/v1"
        />
      </label>
      <label>
        Kunci API (tersimpan terenkripsi, kosongkan bila tidak berubah)
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="sk-…"
          autoComplete="off"
        />
      </label>
      <div className="row">
        <button
          onClick={async () => {
            setMsg("");
            setErr("");
            try {
              const name = providerName.trim();
              const modelId = model.trim();
              const url = baseUrl.trim().replace(/\/+$/, "");
              if (!name) throw new Error("Nama provider wajib diisi.");
              if (!modelId) throw new Error("ID model wajib diisi.");
              if (!url) throw new Error("URL provider wajib diisi.");
              let parsed: URL;
              try {
                parsed = new URL(url);
              } catch {
                throw new Error("URL provider tidak valid.");
              }
              if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
                throw new Error("URL provider harus diawali http:// atau https://.");
              const d = await api(`/api/agents/${agent.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                  modelConfig: {
                    provider: "custom",
                    providerName: name,
                    model: modelId,
                    baseUrl: url,
                  },
                }),
              });
              onSaved(d.agent);
              if (apiKey.trim()) {
                await api(`/api/agents/${agent.id}/credentials`, {
                  method: "PUT",
                  body: JSON.stringify({
                    provider: "custom",
                    apiKey: apiKey.trim(),
                    scope: "organization",
                  }),
                });
                setApiKey("");
              }
              setMsg("Provider tersimpan.");
            } catch (e) {
              setErr(e instanceof Error ? e.message : "Gagal menyimpan provider.");
            }
          }}
        >
          Simpan provider
        </button>
        {msg && (
          <span className="muted" role="status">
            {msg}
          </span>
        )}
      </div>
      {err && (
        <span className="error" role="alert">
          {err}
        </span>
      )}
    </div>
  );
}
function SkillForm({ agentId, refresh }: Any) {
  const [n, setN] = useState("");
  const [d, setD] = useState("");
  const [i, setI] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="col">
      <label>
        Nama skill
        <input value={n} onChange={(e) => setN(e.target.value)} />
      </label>
      <label>
        Deskripsi singkat
        <input
          value={d}
          onChange={(e) => setD(e.target.value)}
          placeholder="Misalnya: membuat laporan spreadsheet dari data kantor"
        />
      </label>
      <label>
        Instruksi
        <textarea value={i} onChange={(e) => setI(e.target.value)} />
      </label>
      <button
        disabled={busy || !n.trim() || !i.trim()}
        onClick={async () => {
          setBusy(true);
          try {
            await api(`/api/agents/${agentId}/skills`, {
              method: "POST",
              body: JSON.stringify({ name: n, description: d, instructions: i }),
            });
            setN("");
            setD("");
            setI("");
            refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        Tambah skill
      </button>
    </div>
  );
}
function SkillItem({ skill, agentId, refresh }: { skill: Any; agentId: string; refresh: Any }) {
  const [editing, setEditing] = useState(false);
  const [d, setD] = useState(String(skill.description ?? ""));
  const [i, setI] = useState(String(skill.instructions ?? ""));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const used = Number(skill.useCount ?? 0);
  const enabled = skill.enabled !== false;
  return (
    <div className="item skill-item">
      <div className="skill-item-head">
        <div>
          <strong>/{skill.name}</strong>
          <span className={`chip ${enabled ? "" : "skill-disabled"}`}>
            {enabled ? "Aktif" : "Nonaktif"}
          </span>
        </div>
        <span className="muted">
          {used === 0 ? "Belum pernah dipakai" : `Dipakai ${used} kali`}
        </span>
      </div>
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      {editing ? (
        <div className="col">
          <label>
            Deskripsi singkat
            <input value={d} onChange={(e) => setD(e.target.value)} />
          </label>
          <label>
            Instruksi
            <textarea value={i} onChange={(e) => setI(e.target.value)} />
          </label>
          <div className="row-actions">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErr("");
                try {
                  await api(`/api/agents/${agentId}/skills/${skill.id}`, {
                    method: "PATCH",
                    body: JSON.stringify({ description: d, instructions: i }),
                  });
                  setEditing(false);
                  refresh();
                } catch (e: any) {
                  setErr(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Simpan perubahan
            </button>
            <button type="button" className="ghost" onClick={() => setEditing(false)}>
              Batal
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="muted">{skill.description || skill.instructions}</div>
          <div className="row-actions">
            <button type="button" className="ghost" onClick={() => setEditing(true)}>
              Ubah
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErr("");
                try {
                  await api(`/api/agents/${agentId}/skills/${skill.id}`, {
                    method: "PATCH",
                    body: JSON.stringify({ enabled: !enabled }),
                  });
                  refresh();
                } catch (e: any) {
                  setErr(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {enabled ? "Matikan" : "Aktifkan"}
            </button>
            {confirming ? (
              <>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api(`/api/agents/${agentId}/skills/${skill.id}`, {
                        method: "DELETE",
                      });
                      refresh();
                    } catch (e: any) {
                      setErr(e.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Hapus permanen
                </button>
                <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                  Batal
                </button>
              </>
            ) : (
              <button type="button" className="ghost danger-text" onClick={() => setConfirming(true)}>
                Hapus
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
function MemoryItem({ entry, agentId, refresh }: { entry: Any; agentId: string; refresh: Any }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const pinned = Boolean(entry.pinned);
  return (
    <div className="item memory-item">
      <div className="memory-item-head">
        <span>{entry.content}</span>
        <button
          type="button"
          className={`icon-button ${pinned ? "is-active" : ""}`}
          aria-pressed={pinned}
          aria-label={pinned ? "Lepas pin memory" : "Pin memory"}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api(`/api/agents/${agentId}/memory/${entry.id}`, {
                method: "PATCH",
                body: JSON.stringify({ pinned: !pinned }),
              });
              refresh();
            } finally {
              setBusy(false);
            }
          }}
        >
          <Pin size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="row-actions">
        {confirming ? (
          <>
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api(`/api/agents/${agentId}/memory/${entry.id}`, { method: "DELETE" });
                  refresh();
                } finally {
                  setBusy(false);
                }
              }}
            >
              Hapus permanen
            </button>
            <button className="ghost" onClick={() => setConfirming(false)}>
              Batal
            </button>
          </>
        ) : (
          <button className="ghost danger-text" onClick={() => setConfirming(true)}>
            Hapus
          </button>
        )}
      </div>
    </div>
  );
}
function MemoryForm({ agentId, refresh }: Any) {
  const [v, setV] = useState("");
  return (
    <div className="col">
      <label>
        Tambah memory
        <input value={v} onChange={(e) => setV(e.target.value)} />
      </label>
      <button
        onClick={async () => {
          await api(`/api/agents/${agentId}/memory`, {
            method: "POST",
            body: JSON.stringify({ content: v }),
          });
          setV("");
          refresh();
        }}
      >
        Simpan memory
      </button>
    </div>
  );
}
function ApiKeysPanel({ agentId, agentName }: { agentId: string; agentName: string }) {
  type KeyRow = {
    id: string;
    name: string;
    keyPrefix: string;
    scopes: string[];
    lastUsedAt?: string | null;
    createdAt?: string | null;
    revokedAt?: string | null;
  };
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["memory:read", "memory:write", "memory:delete"]);
  const [newKey, setNewKey] = useState("");
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const mcpUrl = `${location.origin.replace(/:\d+$/, ":3001")}/mcp`;
  const apiBase = mcpUrl.replace(/\/mcp$/, "");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const d = await api(`/api/agents/${agentId}/api-keys`);
      setKeys(d.apiKeys ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat API key.");
    } finally {
      setLoading(false);
    }
  }, [agentId]);
  useEffect(() => {
    load();
  }, [load]);

  function toggleScope(scope: string, checked: boolean) {
    setScopes((cur) =>
      checked ? Array.from(new Set([...cur, scope])) : cur.filter((s) => s !== scope),
    );
  }

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      setCopied("");
      setError("Gagal menyalin. Salin teksnya secara manual.");
    }
  }

  const mcpHttpConfig = JSON.stringify(
    {
      mcpServers: {
        kataku: {
          url: mcpUrl,
          headers: { Authorization: "Bearer <API_KEY>" },
        },
      },
    },
    null,
    2,
  );
  const mcpStdioConfig = JSON.stringify(
    {
      mcpServers: {
        kataku: {
          command: "bun",
          args: ["run", "apps/mcp-server/src/index.ts"],
          env: { KATAKU_API_URL: apiBase, KATAKU_API_KEY: "<API_KEY>" },
        },
      },
    },
    null,
    2,
  );
  const activeKeys = keys.filter((k) => !k.revokedAt);

  return (
    <div className="col">
      {loading && <p className="empty-note">Memuat API key...</p>}
      {!loading && keys.length === 0 && (
        <p className="empty-note">Belum ada API key untuk agent ini.</p>
      )}
      {activeKeys.map((k) => (
        <div key={k.id} className="item api-key-item">
          <div className="api-key-head">
            <span className="api-key-name">{k.name}</span>
            <span className="chip">{k.keyPrefix}...</span>
          </div>
          <div className="api-key-scopes">
            {(k.scopes ?? []).map((s) => (
              <span key={s} className="chip">
                {s}
              </span>
            ))}
          </div>
          <div className="muted api-key-meta">
            Terakhir dipakai:{" "}
            {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString("id-ID") : "belum pernah"}
          </div>
          <div className="row">
            <button
              type="button"
              className="danger small"
              disabled={busy}
              onClick={async () => {
                if (
                  !confirm(
                    `Cabut API key "${k.name}"? Aplikasi yang memakainya langsung kehilangan akses.`,
                  )
                )
                  return;
                setBusy(true);
                setError("");
                try {
                  await api(`/api/agents/${agentId}/api-keys/${k.id}`, { method: "DELETE" });
                  await load();
                } catch (e) {
                  setError(e instanceof Error ? e.message : "Gagal mencabut API key.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Cabut key
            </button>
          </div>
        </div>
      ))}

      <form
        className="col"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          if (!name.trim()) {
            setError("Nama key wajib diisi.");
            return;
          }
          if (scopes.length === 0) {
            setError("Pilih minimal satu akses.");
            return;
          }
          setBusy(true);
          try {
            const d = await api(`/api/agents/${agentId}/api-keys`, {
              method: "POST",
              body: JSON.stringify({ name: name.trim(), scopes }),
            });
            setNewKey(d.key ?? "");
            setName("");
            await load();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Gagal membuat API key.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Nama key
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Contoh: Claude Desktop"
          />
        </label>
        <fieldset className="scope-fieldset">
          <legend>Akses memory</legend>
          {[
            ["memory:read", "Baca dan cari"],
            ["memory:write", "Tambah"],
            ["memory:delete", "Hapus"],
          ].map(([scope, label]) => (
            <label key={scope} className="scope-option">
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(e) => toggleScope(scope, e.target.checked)}
              />
              <span className="scope-label">{label}</span>
              <code className="scope-code">{scope}</code>
            </label>
          ))}
        </fieldset>
        <div className="row">
          <button type="submit" disabled={busy}>
            {busy ? "Membuat..." : "Buat API key"}
          </button>
        </div>
      </form>

      {newKey && (
        <div className="new-key" role="status">
          <p>Simpan key ini sekarang. Key hanya tampil sekali dan tidak bisa dilihat lagi.</p>
          <code className="key-value">{newKey}</code>
          <div className="row">
            <button type="button" onClick={() => copyText("key", newKey)}>
              {copied === "key" ? "Tersalin" : "Salin key"}
            </button>
            <button type="button" className="ghost" onClick={() => setNewKey("")}>
              Saya sudah menyimpannya
            </button>
          </div>
        </div>
      )}

      <h4>Contoh pemakaian</h4>
      <p className="muted">
        REST: ganti <code>&lt;API_KEY&gt;</code> dengan key agent {agentName}. Endpoint:{" "}
        <code>GET/POST {apiBase}/api/v1/memory</code>,{" "}
        <code>GET {apiBase}/api/v1/memory?q=...</code>,{" "}
        <code>DELETE {apiBase}/api/v1/memory/:id</code>. Header:{" "}
        <code>Authorization: Bearer &lt;API_KEY&gt;</code>.
      </p>
      <pre className="code-block">{`curl ${apiBase}/api/v1/memory \\
  -H "Authorization: Bearer <API_KEY>"`}</pre>
      <div className="row">
        <button
          type="button"
          className="ghost small"
          onClick={() =>
            copyText("curl", `curl ${apiBase}/api/v1/memory -H "Authorization: Bearer <API_KEY>"`)
          }
        >
          {copied === "curl" ? "Tersalin" : "Salin contoh curl"}
        </button>
      </div>
      <p className="muted">MCP lewat HTTP (untuk klien yang mendukung server MCP jarak jauh):</p>
      <pre className="code-block">{mcpHttpConfig}</pre>
      <div className="row">
        <button
          type="button"
          className="ghost small"
          onClick={() => copyText("mcp-http", mcpHttpConfig)}
        >
          {copied === "mcp-http" ? "Tersalin" : "Salin konfigurasi MCP HTTP"}
        </button>
      </div>
      <p className="muted">
        MCP lewat stdio (Claude Desktop dan klien lokal sejenis; jalankan dari folder proyek):
      </p>
      <pre className="code-block">{mcpStdioConfig}</pre>
      <div className="row">
        <button
          type="button"
          className="ghost small"
          onClick={() => copyText("mcp-stdio", mcpStdioConfig)}
        >
          {copied === "mcp-stdio" ? "Tersalin" : "Salin konfigurasi MCP stdio"}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function TaskForm({ agentId, refresh }: Any) {
  const [s, setS] = useState("");
  const [p, setP] = useState("");
  return (
    <div className="col">
      <label>
        Jalankan pada (datetime ISO)
        <input
          value={s}
          onChange={(e) => setS(e.target.value)}
          placeholder="2026-10-28T09:00:00+07:00"
        />
      </label>
      <label>
        Prompt
        <input value={p} onChange={(e) => setP(e.target.value)} />
      </label>
      <button
        onClick={async () => {
          await api(`/api/agents/${agentId}/tasks`, {
            method: "POST",
            body: JSON.stringify({ schedule: s, prompt: p }),
          });
          setS("");
          setP("");
          refresh();
        }}
      >
        Jadwalkan
      </button>
    </div>
  );
}
function TelegramForm({ agentId, channels, refresh }: Any) {
  const [t, setT] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);
  const channel = channels[0];
  return (
    <div className="telegram-app">
      <div className="telegram-app-card">
        <div>
          <strong>Telegram</strong>
          <p className="muted">Direct chat dan group dengan agent ini.</p>
        </div>
        <span className={`chip channel-status ${channel?.status ?? "disconnected"}`}>
          <span className="status-dot" aria-hidden="true" />
          {channel?.status === "connected" ? "Terhubung" : channel?.status === "error" ? "Error" : "Belum terhubung"}
        </span>
      </div>
      {channel?.botUsername && (
        <p className="telegram-bot-name">
          Bot aktif: <strong>@{channel.botUsername}</strong>
        </p>
      )}
      {channel?.error && (
        <div className="error" role="alert">
          {channel.error}
        </div>
      )}
      <div className="row">
        <button type="button" onClick={() => { setError(""); setMsg(""); setOpen(true); }}>
          {channel ? "Ganti koneksi" : "Hubungkan Telegram"}
        </button>
        {channel && !channel.isHome && (
          <button
            type="button"
            className="ghost"
            onClick={async () => {
              setError("");
              try {
                await api(`/api/channels/${channel.id}/home`, { method: "POST" });
                refresh();
              } catch (e: any) {
                setError(e.message);
              }
            }}
          >
            Jadikan home
          </button>
        )}
        {channel && (
          <button
            type="button"
            className="ghost"
            onClick={async () => {
              setError("");
              try {
                await api(`/api/channels/${channel.id}`, { method: "DELETE" });
                refresh();
              } catch (e: any) {
                setError(e.message);
              }
            }}
          >
            Putuskan
          </button>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="info" role="status">{msg}</div>}
      {open && (
        <div className="dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <section className="dialog telegram-dialog" role="dialog" aria-modal="true" aria-labelledby="telegram-dialog-title">
            <button type="button" className="ghost dialog-close" aria-label="Tutup dialog" onClick={() => setOpen(false)}>×</button>
            <h3 id="telegram-dialog-title">Hubungkan Telegram</h3>
            <p className="muted">Buat bot lewat @BotFather, lalu masukkan token bot di bawah. Token hanya digunakan untuk memasang webhook dan tidak ditampilkan kembali.</p>
            <div className="telegram-instructions">
              <p><strong>1.</strong> Buka direct chat bot dan tekan Start, atau tambahkan bot ke group.</p>
              <p><strong>2.</strong> Pastikan PUBLIC_URL server menggunakan HTTPS dan dapat dijangkau Telegram.</p>
              <p><strong>3.</strong> Setelah terhubung, tautkan Telegram ID kamu untuk mulai memakai agent.</p>
            </div>
            <label>
              Token bot
              <input
                autoFocus
                type="password"
                value={t}
                onChange={(e) => setT(e.target.value)}
                placeholder="123456789:AA..."
                autoComplete="off"
              />
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row dialog-actions">
              <button type="button" className="secondary" onClick={() => setOpen(false)}>Batal</button>
              <button
                type="button"
                disabled={busy || t.trim().length < 10}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  setMsg("");
                  try {
                    const d = await api(`/api/agents/${agentId}/channels/telegram`, {
                      method: "POST",
                      body: JSON.stringify({ botToken: t.trim() }),
                    });
                    setMsg(`Terhubung @${d.channel.botUsername}`);
                    setT("");
                    setOpen(false);
                    refresh();
                  } catch (e: any) {
                    setError(e.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Menghubungkan..." : "Hubungkan"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
function LinkForm({ channels, refresh }: Any) {
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!channels[0])
    return (
      <p className="muted">
        Hubungkan Telegram dulu, lalu tautkan ID numerik Telegram kamu. Kirim pesan ke bot untuk
        melihat ID tersebut.
      </p>
    );
  return (
    <div className="col">
      <label>
        ID numerik Telegram kamu
        <input value={id} onChange={(e) => setId(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={busy || !/^\d+$/.test(id.trim())}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await api(`/api/channels/${channels[0].id}/link`, {
              method: "POST",
              body: JSON.stringify({ externalUserId: id.trim() }),
            });
            setId("");
            refresh();
          } catch (e: any) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Menautkan..." : "Tautkan akun saya"}
      </button>
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}
