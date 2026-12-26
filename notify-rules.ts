// The page's notification rules (public/notify-rules.js), for the server's pushes to phones. The compiled app can't
// embed a file to serve it and import the same file as a module, so this runs the embedded text the way the page does,
// with a stand-in for `window`.
import { readFileSync } from "node:fs";
import file from "./public/notify-rules.js" with { type: "file" };
import type { Job, Message } from "./store";

export type NotifyContext = {
  user: string;
  /** Who wrote the message, or whose job it is; undefined for you and for the system. */
  teammate: { name: string; avatar: string } | undefined;
  /** `label` is what the chat list shows: "#launch", or the teammate's name in a DM. */
  channel: { name: string; dm: unknown; label: string } | undefined;
  level: "all" | "mentions" | "off";
  muted: boolean;
  looking: boolean;
};
export type Notice<C extends string = "MESSAGE" | "PERMISSION" | "PERMISSION_LONG" | "JOB"> = { title: string; body: string; urgent: boolean; category: C };

export const NotifyRules: {
  forMessage(message: Pick<Message, "kind" | "text" | "meta">, ctx: NotifyContext): Notice<"MESSAGE" | "PERMISSION" | "PERMISSION_LONG"> | null;
  forJob(before: Pick<Job, "status"> | null | undefined, job: Pick<Job, "id" | "status" | "title">, ctx: NotifyContext): Notice<"JOB"> | null;
  plain(text: string): string;
  /** What a permission card asks for, in full: "Bash: <the whole command>", not the card's shortened summary. */
  asked(permission: { tool: string; rule?: string; summary?: string }): string;
} = (() => {
  const page: Record<string, any> = {};
  new Function("window", readFileSync(file, "utf8"))(page);
  return page.NotifyRules;
})();
