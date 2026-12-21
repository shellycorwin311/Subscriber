import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { requireStaffAuth } from "../middleware/auth";
import { actorFromRequest, diffFields, recordChanges, recordEvent } from "../services/audit";

export const subscribersRouter = Router();

const createSubscriberSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().email(),
  phone: z.string().optional(),
  billingAddressLine1: z.string().optional(),
  billingCity: z.string().optional(),
  billingState: z.string().optional(),
  billingZip: z.string().optional(),
  deliveryAddressLine1: z.string().optional(),
  deliveryCity: z.string().optional(),
  deliveryState: z.string().optional(),
  deliveryZip: z.string().optional(),
});

// Create a subscriber (self-serve signup or CS-created account)
subscribersRouter.post("/", requireStaffAuth, async (req, res) => {
  const parsed = createSubscriberSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const existing = await prisma.subscriber.findUnique({
    where: { email: parsed.data.email },
  });
  if (existing) {
    return res.status(409).json({ error: "A subscriber with this email already exists" });
  }

  const subscriber = await prisma.subscriber.create({ data: parsed.data });
  res.status(201).json(subscriber);
});

// A subscriber viewing/managing their own account (self-serve portal)
subscribersRouter.get("/me/:id", requireStaffAuth, async (req, res) => {
  const subscriber = await prisma.subscriber.findUnique({
    where: { id: req.params.id },
    include: { subscriptions: { include: { paper: true } } },
  });
  if (!subscriber) return res.status(404).json({ error: "Not found" });
  res.json(subscriber);
});

// Staff: look up a subscriber by id (used by the CS/admin dashboard's
// detail page). Deliberately separate from /me/:id above, which is
// unauthenticated and meant only for the self-serve portal.
subscribersRouter.get("/:id", requireStaffAuth, async (req, res) => {
  const subscriber = await prisma.subscriber.findUnique({
    where: { id: req.params.id },
    include: { subscriptions: { include: { paper: true } } },
  });
  if (!subscriber) return res.status(404).json({ error: "Not found" });
  res.json(subscriber);
});

// Staff search - the core lookup tool for Customer Service.
// Matches on name, email, or phone.
subscribersRouter.get("/", requireStaffAuth, async (req, res) => {
  const q = (req.query.q as string) || "";
  const page = Number(req.query.page ?? 1);
  const pageSize = Number(req.query.pageSize ?? 25);

  const subscribers = await prisma.subscriber.findMany({
    where: q
      ? {
          OR: [
            { firstName: { contains: q, mode: "insensitive" } },
            { lastName: { contains: q, mode: "insensitive" } },
            { email: { contains: q, mode: "insensitive" } },
            { phone: { contains: q } },
            ...(/^\d+$/.test(q) && q.length < 10
              ? [{ subscriptions: { some: { newzwareSubNum: Number(q) } } }]
              : []),
          ],
        }
      : undefined,
    include: { subscriptions: { include: { paper: true } } },
    skip: (page - 1) * pageSize,
    take: pageSize,
    orderBy: { lastName: "asc" },
  });

  res.json(subscribers);
});

// Staff: adjust a subscriber's account (address, contact info)
const TRACKED_SUBSCRIBER_FIELDS = [
  "email",
  "phone",
  "billingAddressLine1",
  "billingAddressLine2",
  "billingCity",
  "billingState",
  "billingZip",
  "deliveryAddressLine1",
  "deliveryAddressLine2",
  "deliveryCity",
  "deliveryState",
  "deliveryZip",
];

const editSubscriberSchema = z
  .object({
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().nullable(),
    billingAddressLine1: z.string().nullable(),
    billingAddressLine2: z.string().nullable(),
    billingCity: z.string().nullable(),
    billingState: z.string().nullable(),
    billingZip: z.string().nullable(),
    deliveryAddressLine1: z.string().nullable(),
    deliveryAddressLine2: z.string().nullable(),
    deliveryCity: z.string().nullable(),
    deliveryState: z.string().nullable(),
    deliveryZip: z.string().nullable(),
  })
  .partial();

subscribersRouter.patch("/:id", requireStaffAuth, async (req, res) => {
  const parsedEdit = editSubscriberSchema.safeParse(req.body);
  if (!parsedEdit.success) return res.status(400).json({ error: parsedEdit.error.flatten() });
  const before = await prisma.subscriber.findUnique({ where: { id: req.params.id } });
  if (!before) return res.status(404).json({ error: "Not found" });

  const subscriber = await prisma.subscriber.update({
    where: { id: req.params.id },
    data: parsedEdit.data,
    include: { subscriptions: { include: { paper: true } } },
  });

  const actor = await actorFromRequest(req);
  const changed = diffFields(before, subscriber, TRACKED_SUBSCRIBER_FIELDS);
  await recordChanges({
    entityType: "Subscriber",
    entityId: subscriber.id,
    subscriberId: subscriber.id,
    before,
    after: subscriber,
    fields: TRACKED_SUBSCRIBER_FIELDS,
    actor,
    type: changed.some((c) => /^(billing|delivery)/.test(c.fieldName))
      ? "ADDRESS_CHANGE"
      : "CONTACT_CHANGE",
  });
  res.json(subscriber);
});

// Staff: a subscriber's activity timeline (notes, status changes, address
// changes), newest first, with the old -> new values for each change.
subscribersRouter.get("/:id/timeline", requireStaffAuth, async (req, res) => {
  const events = await prisma.activityEvent.findMany({
    where: { subscriberId: req.params.id },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const rows = events.length
    ? await prisma.auditLog.findMany({
        where: { eventId: { in: events.map((e) => e.id) } },
        orderBy: { createdAt: "asc" },
      })
    : [];
  res.json(
    events.map((e) => ({
      ...e,
      changes: rows
        .filter((r) => r.eventId === e.id)
        .map((r) => ({ fieldName: r.fieldName, oldValue: r.oldValue, newValue: r.newValue })),
    }))
  );
});

// Staff: add a note to a subscriber's timeline.
const noteSchema = z.object({ text: z.string().trim().min(1).max(2000) });

subscribersRouter.post("/:id/notes", requireStaffAuth, async (req, res) => {
  const parsed = noteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Write something in the note first." });
  }
  const exists = await prisma.subscriber.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });
  if (!exists) return res.status(404).json({ error: "Not found" });

  const actor = await actorFromRequest(req);
  const eventId = await recordEvent({
    subscriberId: req.params.id,
    type: "NOTE",
    summary: parsed.data.text,
    actor,
  });
  if (!eventId) return res.status(500).json({ error: "Couldn't save the note" });
  const event = await prisma.activityEvent.findUnique({ where: { id: eventId } });
  res.status(201).json({ ...event, changes: [] });
});
