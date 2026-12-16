import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentClientAccount } from "@/lib/auth/client-session";
import { CLIENT_EDIT_WINDOW_MS } from "@/lib/message-edit";

/**
 * A client edits the text of one of their own messages, within
 * CLIENT_EDIT_WINDOW_MS of sending it, so they can fix a typo but can't
 * rewrite something the admin has already acted on. Stamps `editedAt`; the
 * change reaches the admin through the Realtime UPDATE on `messages`.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; messageId: string }> },
) {
  const account = await getCurrentClientAccount();
  if (!account) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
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
    include: {
      ticket: { select: { clientAccountId: true, isInquiry: true, inquiryEndedAt: true } },
    },
  });
  // Someone else's ticket reads as "not found", same as the other portal routes.
  if (
    !message ||
    message.ticketId !== ticketId ||
    message.ticket.clientAccountId !== account.id
  ) {
    return NextResponse.json({ error: "Message not found." }, { status: 404 });
  }
  if (message.senderType !== "CLIENT" || message.senderId !== account.id) {
    return NextResponse.json(
      { error: "You can only edit your own messages." },
      { status: 403 },
    );
  }
  if (message.ticket.isInquiry && message.ticket.inquiryEndedAt) {
    return NextResponse.json({ error: "This chat has ended." }, { status: 409 });
  }
  if (Date.now() - message.createdAt.getTime() > CLIENT_EDIT_WINDOW_MS) {
    return NextResponse.json(
      { error: "Messages can only be edited for 15 minutes after sending." },
      { status: 409 },
    );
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
