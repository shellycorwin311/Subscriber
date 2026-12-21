import { Router, Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { requireStaffAuth } from "../middleware/auth";
import { actorFromRequest, recordChanges, recordEvent } from "../services/audit";

export const subscriptionsRouter = Router();

const createSubscriptionSchema = z.object({
  subscriberId: z.string(),
  paperId: z.string(),
  type: z.enum(["PRINT", "DIGITAL", "PRINT_DIGITAL"]),
  tier: z.string(),
  startDate: z.coerce.date(),
  renewalDate: z.coerce.date(),
});

// Create a new subscription for a subscriber (sign-up flow step 2, after
// the Authorize.net payment profile has been created/charged).
subscriptionsRouter.post("/", requireStaffAuth, async (req, res) => {
  const parsed = createSubscriptionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const subscription = await prisma.subscription.create({
    data: { ...parsed.data, status: "PENDING" },
  });
  const actor = await actorFromRequest(req);
  await recordEvent({
    subscriberId: subscription.subscriberId,
    subscriptionId: subscription.id,
    type: "SUBSCRIPTION_CREATED",
    summary: "New subscription created (pending first payment)",
    actor,
  });
  res.status(201).json(subscription);
});

type Status = "PENDING" | "ACTIVE" | "PAUSED" | "LAPSED" | "CANCELED";

// Shared by pause / resume / cancel / activate: changes the status and
// writes the change to the subscriber's history.
async function changeStatus(
  req: Request,
  res: Response,
  status: Status,
  extra: { pausedAt?: Date | null; canceledAt?: Date | null },
  verb: string
) {
  const before = await prisma.subscription.findUnique({
    where: { id: req.params.id },
    include: { paper: true },
  });
  if (!before) return res.status(404).json({ error: "Subscription not found" });

  const subscription = await prisma.subscription.update({
    where: { id: req.params.id },
    data: { status, ...extra },
    include: { paper: true },
  });

  const actor = await actorFromRequest(req);
  await recordChanges({
    entityType: "Subscription",
    entityId: subscription.id,
    subscriberId: subscription.subscriberId,
    subscriptionId: subscription.id,
    before,
    after: subscription,
    fields: ["status", "pausedAt", "canceledAt"],
    actor,
    type: "STATUS_CHANGE",
    summary:
      `${verb} ${before.paper.name}` +
      (before.newzwareSubNum ? ` (acct ${before.newzwareSubNum})` : ""),
  });
  res.json(subscription);
}

// Pause delivery (vacation hold) - self-serve or CS-initiated
subscriptionsRouter.post("/:id/pause", requireStaffAuth, (req, res) =>
  changeStatus(req, res, "PAUSED", { pausedAt: new Date() }, "Paused")
);

// Resume a paused subscription
subscriptionsRouter.post("/:id/resume", requireStaffAuth, (req, res) =>
  changeStatus(req, res, "ACTIVE", { pausedAt: null }, "Resumed")
);

// Cancel outright
subscriptionsRouter.post("/:id/cancel", requireStaffAuth, (req, res) =>
  changeStatus(req, res, "CANCELED", { canceledAt: new Date() }, "Canceled")
);

// Mark a subscription active - called once Authorize.net confirms the
// first successful charge (from the payments webhook handler).
subscriptionsRouter.post("/:id/activate", requireStaffAuth, (req, res) =>
  changeStatus(req, res, "ACTIVE", {}, "Activated")
);
