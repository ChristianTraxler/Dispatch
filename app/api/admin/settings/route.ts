import "server-only";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, AuthRequiredError, AdminRequiredError } from "@/lib/auth/admin-guard";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { WeeklyHours } from "@/lib/availability";
import { todayInTimezone } from "@/lib/vacation-helpers";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof AuthRequiredError) return NextResponse.json({ error: err.message }, { status: 401 });
    if (err instanceof AdminRequiredError) return NextResponse.json({ error: err.message }, { status: 403 });
    throw err;
  }

  const row = await prisma.adminSettings.findUnique({ where: { id: "global" } });
  if (!row) return NextResponse.json({ error: "Settings not initialized." }, { status: 500 });
  return NextResponse.json({
    timezone: row.timezone,
    hours: row.hours,
    oooEnabled: row.oooEnabled,
    oooFrom: row.oooFrom?.toISOString() ?? null,
    oooUntil: row.oooUntil?.toISOString() ?? null,
    oooMessage: row.oooMessage,
    holidays: row.holidays,
    emergencyFeeCents: row.emergencyFeeCents,
    outOfTown: row.outOfTown,
    emailOnTicketClosed: row.emailOnTicketClosed,
  });
}

interface PatchBody {
  timezone?: string;
  hours?: WeeklyHours;
  oooEnabled?: boolean;
  oooFrom?: string | null;
  oooUntil?: string | null;
  oooMessage?: string | null;
  holidays?: string[];
  emergencyFeeCents?: number;
  outOfTown?: boolean;
  emailOnTicketClosed?: boolean;
}

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAY_KEYS = ["0", "1", "2", "3", "4", "5", "6"] as const;

function isValidIanaTz(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

function validateHours(h: unknown): h is WeeklyHours {
  if (!h || typeof h !== "object") return false;
  for (const k of WEEKDAY_KEYS) {
    const day = (h as Record<string, unknown>)[k];
    if (!day || typeof day !== "object") return false;
    const d = day as { enabled?: unknown; open?: unknown; close?: unknown };
    if (typeof d.enabled !== "boolean") return false;
    if (d.enabled) {
      if (typeof d.open !== "string" || !HHMM.test(d.open)) return false;
      if (typeof d.close !== "string" || !HHMM.test(d.close)) return false;
      if (d.open >= d.close) return false; // string compare works for HH:mm
    }
  }
  return true;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function validateAndNormalizeHolidays(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  if (input.length > 100) return null;
  const out: string[] = [];
  for (const v of input) {
    if (typeof v !== "string" || !YMD.test(v)) return null;
    // catch fake dates like 2026-02-30: round-trip through Date and compare.
    const d = new Date(`${v}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    const round = `${d.getUTCFullYear().toString().padStart(4, "0")}-${(d.getUTCMonth() + 1)
      .toString()
      .padStart(2, "0")}-${d.getUTCDate().toString().padStart(2, "0")}`;
    if (round !== v) return null;
    out.push(v);
  }
  return Array.from(new Set(out)).sort();
}

export async function PATCH(req: Request) {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof AuthRequiredError) return NextResponse.json({ error: err.message }, { status: 401 });
    if (err instanceof AdminRequiredError) return NextResponse.json({ error: err.message }, { status: 403 });
    throw err;
  }

  let body: PatchBody;
  try { body = (await req.json()) as PatchBody; } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }

  const data: Record<string, unknown> = {};

  if (body.timezone !== undefined) {
    if (typeof body.timezone !== "string" || !isValidIanaTz(body.timezone)) {
      return NextResponse.json({ error: "Invalid timezone." }, { status: 400 });
    }
    data.timezone = body.timezone;
  }
  if (body.hours !== undefined) {
    if (!validateHours(body.hours)) {
      return NextResponse.json({ error: "Invalid hours: each enabled day needs HH:mm open<close." }, { status: 400 });
    }
    data.hours = body.hours;
  }
  if (body.oooEnabled !== undefined) {
    if (typeof body.oooEnabled !== "boolean") return NextResponse.json({ error: "Invalid oooEnabled." }, { status: 400 });
    data.oooEnabled = body.oooEnabled;
  }
  if (body.oooFrom !== undefined) {
    if (body.oooFrom === null) {
      data.oooFrom = null;
    } else {
      const d = new Date(body.oooFrom);
      if (Number.isNaN(d.getTime())) return NextResponse.json({ error: "Invalid oooFrom." }, { status: 400 });
      data.oooFrom = d;
    }
  }
  if (body.oooUntil !== undefined) {
    if (body.oooUntil === null) {
      data.oooUntil = null;
    } else {
      const d = new Date(body.oooUntil);
      if (Number.isNaN(d.getTime())) return NextResponse.json({ error: "Invalid oooUntil." }, { status: 400 });
      data.oooUntil = d;
    }
  }
  if (data.oooFrom instanceof Date && data.oooUntil instanceof Date && data.oooFrom >= data.oooUntil) {
    return NextResponse.json({ error: "oooFrom must be before oooUntil." }, { status: 400 });
  }
  if (body.oooMessage !== undefined) {
    if (body.oooMessage !== null && typeof body.oooMessage !== "string") {
      return NextResponse.json({ error: "Invalid oooMessage." }, { status: 400 });
    }
    if (typeof body.oooMessage === "string" && body.oooMessage.length > 280) {
      return NextResponse.json({ error: "oooMessage too long (280 max)." }, { status: 400 });
    }
    data.oooMessage = body.oooMessage;
  }
  if (body.holidays !== undefined) {
    const normalized = validateAndNormalizeHolidays(body.holidays);
    if (!normalized) {
      return NextResponse.json(
        { error: "Invalid holidays: each must be a valid YYYY-MM-DD." },
        { status: 400 },
      );
    }
    data.holidays = normalized;
  }
  if (body.emergencyFeeCents !== undefined) {
    if (
      typeof body.emergencyFeeCents !== "number" ||
      !Number.isInteger(body.emergencyFeeCents) ||
      body.emergencyFeeCents < 0 ||
      body.emergencyFeeCents > 1_000_000
    ) {
      return NextResponse.json(
        { error: "Invalid emergencyFeeCents: integer between 0 and 1000000 (i.e. $0–$10,000)." },
        { status: 400 },
      );
    }
    data.emergencyFeeCents = body.emergencyFeeCents;
  }
  if (body.outOfTown !== undefined) {
    if (typeof body.outOfTown !== "boolean") {
      return NextResponse.json({ error: "Invalid outOfTown." }, { status: 400 });
    }
    data.outOfTown = body.outOfTown;
  }
  if (body.emailOnTicketClosed !== undefined) {
    if (typeof body.emailOnTicketClosed !== "boolean") {
      return NextResponse.json({ error: "Invalid emailOnTicketClosed." }, { status: 400 });
    }
    data.emailOnTicketClosed = body.emailOnTicketClosed;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "No fields to update." }, { status: 400 });
  }

  const willTurnOffOutOfTown = body.outOfTown === false;

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.adminSettings.upsert({
      where: { id: "global" },
      update: data,
      create: {
        id: "global",
        timezone: (data.timezone as string | undefined) ?? "America/New_York",
        hours: (data.hours as object | undefined) ?? {},
        oooEnabled: (data.oooEnabled as boolean | undefined) ?? false,
        oooFrom: (data.oooFrom as Date | null | undefined) ?? null,
        oooUntil: (data.oooUntil as Date | null | undefined) ?? null,
        oooMessage: (data.oooMessage as string | null | undefined) ?? null,
        holidays: (data.holidays as string[] | undefined) ?? [],
        emergencyFeeCents: (data.emergencyFeeCents as number | undefined) ?? 5000,
        outOfTown: (data.outOfTown as boolean | undefined) ?? false,
        emailOnTicketClosed: (data.emailOnTicketClosed as boolean | undefined) ?? false,
      },
    });

    if (willTurnOffOutOfTown) {
      const today = todayInTimezone(u.timezone);
      await tx.vacation.deleteMany({
        where: {
          AND: [
            { startDate: { lte: new Date(`${today}T00:00:00Z`) } },
            { endDate:   { gte: new Date(`${today}T00:00:00Z`) } },
          ],
        },
      });
    }

    return u;
  });

  // Broadcast so any open chat widget refreshes immediately.
  // We MUST wait for SUBSCRIBED before sending — sending earlier silently drops
  // the message. Mirror the pattern used in lib/realtime/use-ticket-channel.ts.
  try {
    const supabase = supabaseAdmin();
    const ch = supabase.channel("admin-status");
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => resolve(), 2000); // give up after 2s
      ch.subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timeout);
          await ch.send({ type: "broadcast", event: "settings-changed", payload: { at: Date.now() } });
          resolve();
        }
      });
    });
    void supabase.removeChannel(ch);
  } catch {
    // Best-effort. Polling will catch up within 60s.
  }

  return NextResponse.json({
    timezone: updated.timezone,
    hours: updated.hours,
    oooEnabled: updated.oooEnabled,
    oooFrom: updated.oooFrom?.toISOString() ?? null,
    oooUntil: updated.oooUntil?.toISOString() ?? null,
    oooMessage: updated.oooMessage,
    holidays: updated.holidays,
    emergencyFeeCents: updated.emergencyFeeCents,
    outOfTown: updated.outOfTown,
    emailOnTicketClosed: updated.emailOnTicketClosed,
  });
}
