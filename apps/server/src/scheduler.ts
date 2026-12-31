import { sweepProjectSourceCleanup } from "./coding/projects";
import { sql } from "./db";
import { deliverProactive } from "./telegram";

// Minimal scheduler: every 30s run due one-shot tasks (schedule is ISO datetime) and deliver via home channel.
export function startScheduler() {
  setInterval(() => {
    if (process.env.BROWSER_R2_PRIVATE_CONFIRMED === "true")
      void import("./browser/screenshots")
        .then(({ sweepBrowserScreenshots }) => sweepBrowserScreenshots())
        .catch(() => console.warn("Browser screenshot cleanup will retry."));
    void import("./browser/cleanup")
      .then(({ sweepBrowserSessionsIfPresent }) => sweepBrowserSessionsIfPresent())
      .catch(() => console.warn("Browser cleanup scheduler will retry."));
    void sweepProjectSourceCleanup().catch((error) =>
      console.error(
        "Project cleanup scheduler failed",
        error instanceof Error ? error.name : "unknown",
      ),
    );
  }, 30_000);
  setInterval(async () => {
    try {
      const due = await sql<
        any[]
      >`SELECT * FROM scheduled_tasks WHERE enabled=true AND next_run_at IS NOT NULL AND next_run_at <= now() LIMIT 20`;
      for (const t of due) {
        try {
          const channels = await sql<
            any[]
          >`SELECT * FROM channels WHERE agent_id=${t.agent_id} AND is_home=true LIMIT 1`;
          const ch = channels[0];
          if (ch) {
            const cu = await sql<
              any[]
            >`SELECT external_user_id FROM channel_users WHERE channel_id=${ch.id} AND user_id=${t.user_id} AND status='allowed' LIMIT 1`;
            if (cu[0]) await deliverProactive(ch, cu[0].external_user_id, `⏰ ${t.prompt}`);
          }
          await sql`UPDATE scheduled_tasks SET last_run_at=now(), next_run_at=NULL, enabled=false WHERE id=${t.id}`;
        } catch (e) {
          console.error("scheduled task failed", t.id, e);
        }
      }
    } catch (e) {
      console.error("scheduler tick failed", e);
    }
  }, 30_000);
}
