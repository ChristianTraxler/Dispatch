import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  requireAdmin,
  AuthRequiredError,
  AdminRequiredError,
} from "@/lib/auth/admin-guard";

/**
 * Edit the text of one of the admin's own messages. Stamps `editedAt` so both
 * chats can show "edited". The client is not notified again: the change
 * reaches an open chat through the Realtime UPDATE on `messages`.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    await requireAdmin();
  } catch (e) {
    if (e instanceof AuthRequiredError || e instanceof AdminRequiredError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }

  const { id: ticketId, messageId } = await context.params;

  let payload: { body?: unknown };
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const body = typeof payload.body === "string" ? payload.body.trim() : "";

  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { ticket: { select: { isInquiry: true, inquiryEndedAt: true } } },
  });
  if (!message || message.ticketId !== ticketId) {
    return NextResponse.json({ error: "Message not found." }, { status: 404 });
  }
  if (message.senderType !== "ADMIN") {
    return NextResponse.json(
      { error: "You can only edit your own messages." },
      { status: 403 },
    );
  }
  if (message.ticket.isInquiry && message.ticket.inquiryEndedAt) {
    return NextResponse.json({ error: "This chat has ended." }, { status: 409 });
  }
  const hasAttachments =
    Array.isArray(message.attachments) && message.attachments.length > 0;
  if (!body && !hasAttachments) {
    return NextResponse.json({ error: "Message can't be empty." }, { status: 400 });
  }
  if (body === message.body) {
    return NextResponse.json({
      message: { id: message.id, body: message.body, editedAt: message.editedAt?.toISOString() ?? null },
    });
  }

  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { body, editedAt: new Date() },
  });

  return NextResponse.json({
    message: {
      id: updated.id,
      body: updated.body,
      editedAt: updated.editedAt?.toISOString() ?? null,
    },
  });
}
