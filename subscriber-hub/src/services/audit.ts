import { Request } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../db";

export interface Actor {
  type: "STAFF" | "SYSTEM";
  id: string | null;
  label: string;
}

export interface FieldChange {
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
}

/**
 * Works out who is making a request. Reads the staff login token if there is
 * one, so it works on routes with or without the staff guard.
 */
export async function actorFromRequest(req: Request): Promise<Actor> {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET as string) as {
        id: string;
      };
      const staff = await prisma.staffUser.findUnique({
        where: { id: payload.id },
        select: { email: true },
      });
      return { type: "STAFF", id: payload.id, label: staff?.email ?? "staff" };
    } catch {
      // fall through to the system actor
    }
  }
  return { type: "SYSTEM", id: null, label: "No staff login (system)" };
}

function norm(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/** Lists the fields (out of `fields`) whose value differs between before and after. */
export function diffFields(before: object, after: object, fields: string[]): FieldChange[] {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const out: FieldChange[] = [];
  for (const f of fields) {
    const o = norm(b[f]);
    const n = norm(a[f]);
    if (o !== n) out.push({ fieldName: f, oldValue: o, newValue: n });
  }
  return out;
}

function friendly(field: string): string {
  if (field.startsWith("delivery")) return "delivery address";
  if (field.startsWith("billing")) return "billing address";
  if (field === "renewalDate") return "renewal date";
  if (field === "pausedAt") return "hold date";
  if (field === "canceledAt") return "cancel date";
  return field;
}

export function describeFields(changes: FieldChange[]): string {
  return Array.from(new Set(changes.map((c) => friendly(c.fieldName)))).join(", ");
}

/** Adds one line to a subscriber's activity timeline. Never throws. */
export async function recordEvent(opts: {
  subscriberId: string;
  subscriptionId?: string | null;
  type: string;
  summary: string;
  actor: Actor;
}): Promise<string | null> {
  try {
    const ev = await prisma.activityEvent.create({
      data: {
        subscriberId: opts.subscriberId,
        subscriptionId: opts.subscriptionId ?? null,
        type: opts.type,
        summary: opts.summary,
        actorType: opts.actor.type,
        actorId: opts.actor.id,
        actorLabel: opts.actor.label,
      },
    });
    return ev.id;
  } catch (err) {
    console.error("Couldn't record activity event:", err);
    return null;
  }
}

/**
 * Compares before and after, and if anything changed writes one timeline
 * event plus one audit row per changed field. Never throws, so a logging
 * problem can't block the change itself.
 */
export async function recordChanges(opts: {
  entityType: string;
  entityId: string;
  subscriberId: string;
  subscriptionId?: string | null;
  before: object;
  after: object;
  fields: string[];
  actor: Actor;
  type: string;
  summary?: string;
  reason?: string | null;
}): Promise<void> {
  const changes = diffFields(opts.before, opts.after, opts.fields);
  if (changes.length === 0) return;
  try {
    const eventId = await recordEvent({
      subscriberId: opts.subscriberId,
      subscriptionId: opts.subscriptionId,
      type: opts.type,
      summary: opts.summary ?? `Changed ${describeFields(changes)}`,
      actor: opts.actor,
    });
    await prisma.auditLog.createMany({
      data: changes.map((c) => ({
        eventId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        subscriberId: opts.subscriberId,
        fieldName: c.fieldName,
        oldValue: c.oldValue,
        newValue: c.newValue,
        actorType: opts.actor.type,
        actorId: opts.actor.id,
        actorLabel: opts.actor.label,
        reason: opts.reason ?? null,
      })),
    });
  } catch (err) {
    console.error("Couldn't write the change history:", err);
  }
}
