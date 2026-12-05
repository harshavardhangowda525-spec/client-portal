import { z } from "zod";
import { withDb, SYSTEM } from "./core";
import { parse } from "./validate";
import { ruleBasedAnswer, aiAnswer } from "./advisor";
import { getGrowthSettings as getMarketplaceSettings, type Service } from "./marketplace";
import { aiConfigured } from "./ai";
import { AppError, notFound } from "@/lib/errors";
import { sha256 } from "@/lib/crypto";
import { istToday } from "@/lib/dates";

/**
 * Public AI consultant on referral landing pages. Stateless: the conversation lives in the visitor's browser and nothing
 * they type is stored. Recommends only catalogue services, with the same guardrails as the client advisor
 * (no invented prices, timelines or guarantees). Rate-limited per hashed IP per day; only works on an active referral link.
 */
const MAX_PER_DAY = 20;
const schema = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(1500) })).min(1).max(12),
  category: z.string().trim().max(100).optional().nullable(),
});

export async function publicConsult(token: string, input: unknown, ip?: string | null) {
  const d = parse(schema, input);
  if (d.messages[d.messages.length - 1].role !== "user") throw new AppError("Please type a question.");
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) throw notFound();
  return withDb(SYSTEM, async (tx) => {
    const [link] = await tx<{ id: string }[]>`select id from referral_links where token = ${token} and status = 'active' and (expires_at is null or expires_at > now())`;
    if (!link) throw notFound("This link isn't active any more.");
    const day = istToday();
    const [u] = await tx<{ count: number }[]>`insert into public_consult_usage (ip_hash, day, count) values (${sha256(`consult|${ip || "unknown"}|${day}`)}, ${day}, 1)
      on conflict (ip_hash, day) do update set count = public_consult_usage.count + 1 returning count`;
    if (u.count > MAX_PER_DAY) throw new AppError("You've reached today's limit. Send us your enquiry below and our team will help personally.", "rate_limited");
    const services = await tx<Service[]>`select * from service_catalog where is_active order by position`;
    const q = d.messages[d.messages.length - 1].content;
    const settings = await getMarketplaceSettings();
    let answer: { reply: string; services: string[] } | null = null;
    if (settings.advisor_enabled && aiConfigured()) {
      const ai = await aiAnswer(d.messages, d.category ?? null, services).catch(() => null);
      if (ai?.reply) answer = { reply: ai.reply, services: ai.services };
    }
    answer ??= ruleBasedAnswer(d.messages.filter((m) => m.role === "user").map((m) => m.content).join(" ") + " " + q, services);
    const bySlug = new Map(services.map((s) => [s.slug, s]));
    return { reply: answer.reply, services: answer.services.map((s) => bySlug.get(s)).filter(Boolean).map((s) => ({ slug: s!.slug, name: s!.name, summary: s!.summary, price_label: s!.price_label })) };
  });
}
