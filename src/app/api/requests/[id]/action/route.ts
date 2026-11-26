import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { formatCalendarDate, formatSlotTime, parseSlotRange, slotStartDate } from "@/lib/scheduling";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  
  if (!session?.user || session.user.role !== "PROFESSOR") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  if (!id) {
    return Response.json({ error: "Request ID is required" }, { status: 400 });
  }

  try {
    const { action, availabilityId, professorNote } = await req.json() as { 
      action: "ACCEPT" | "REJECT"; 
      availabilityId?: string;
      professorNote?: string;
    };

    if (action !== "ACCEPT" && action !== "REJECT") {
      return Response.json({ error: "Invalid action" }, { status: 400 });
    }

    if (action === "ACCEPT" && !availabilityId) {
      return Response.json({ error: "Must select a time slot to confirm" }, { status: 400 });
    }

    const request = await prisma.appointmentRequest.findUnique({
      where: { id },
      include: {
        user: true,
        preferences: {
          include: { availability: true }
        }
      }
    });

    if (!request || request.status !== "PENDING") {
      return Response.json({ error: "Request not found or already processed" }, { status: 400 });
    }

    const updatedRequest = await prisma.$transaction(async (tx) => {
      if (action === "ACCEPT") {
        // A professor may only confirm one of the slots the student actually requested.
        const isPreferredSlot = request.preferences.some(
          (preference) => preference.availabilityId === availabilityId
        );
        if (!isPreferredSlot) {
          throw new Error("Selected time slot was not requested by this student");
        }

        const availabilityBeforeClaim = await tx.availability.findUnique({ where: { id: availabilityId! } });
        const capacity = await tx.$queryRaw<{ bookedCount: number }[]>`
          SELECT "bookedCount" FROM "Availability"
          WHERE "id" = ${availabilityId} AND "status" = 'AVAILABLE' AND "bookedCount" < 3
          FOR UPDATE
        `;
        if (!availabilityBeforeClaim || capacity.length === 0) {
          throw new Error("Selected time slot is no longer available");
        }
        const bookedCount = Number(capacity[0].bookedCount);
        // A standard one-hour window is divided into three 20-minute appointments.
        await tx.$executeRaw`
          UPDATE "Availability"
          SET "bookedCount" = ${bookedCount + 1}, "status" = ${bookedCount + 1 === 3 ? "BOOKED" : "AVAILABLE"}
          WHERE "id" = ${availabilityId}
        `;

        const availability = await tx.availability.findUnique({
          where: { id: availabilityId! },
        });
        if (!availability) {
          throw new Error("Selected time slot no longer exists");
        }

        const range = parseSlotRange(availability.timeSlot || "");
        const confirmedTimeSlot = range && range.end - range.start === 60
          ? `${formatSlotTime(range.start + bookedCount * 20)} - ${formatSlotTime(range.start + (bookedCount + 1) * 20)}`
          : availability.timeSlot;

        // Accept request
        const updated = await tx.appointmentRequest.update({
          where: { id },
          data: {
            status: "ACCEPTED",
            confirmedDate: availability.date,
            confirmedTimeSlot,
            professorNote
          }
        });
        await tx.$executeRaw`UPDATE "AppointmentRequest" SET "confirmedAvailabilityId" = ${availability.id} WHERE "id" = ${id}`;

        // Queue the email atomically with appointment confirmation.
        if (request.user.email) {
          const studentName = request.user.name || "there";
          const date = formatCalendarDate(availability.date, "EEEE, MMMM d, yyyy");
          const timeSlot = confirmedTimeSlot || "Please contact the Professor for the time";
          const note = professorNote?.trim();
          const subject = "Your Professor of Practice appointment is confirmed";
          const text = ["Hello " + studentName + ",", "", "Your appointment with the Professor of Practice has been confirmed.", "Date: " + date, "Time: " + timeSlot, note ? "Note from the professor: " + note : "", "", "Please keep this email for your reference.", "ChatWithGP"].filter(Boolean).join("\n");
          const html = '<div style="font-family:Arial,sans-serif;line-height:1.6;color:#172033"><h2>Appointment confirmed</h2><p>Hello ' + escapeHtml(studentName) + ',</p><p>Your appointment with the Professor of Practice has been confirmed.</p><p><strong>Date:</strong> ' + escapeHtml(date) + '<br/><strong>Time:</strong> ' + escapeHtml(timeSlot) + '</p>' + (note ? '<p><strong>Note from the professor:</strong> ' + escapeHtml(note) + '</p>' : "") + '<p>Please keep this email for your reference.</p><p>ChatWithGP</p></div>';
          await tx.emailOutbox.create({ data: { requestId: id, eventType: "APPOINTMENT_CONFIRMED", recipient: request.user.email, subject, html, text } });
          const startsAt = slotStartDate(availability.date, timeSlot);
          if (startsAt) {
            const reminderAt = new Date(startsAt.getTime() - 24 * 60 * 60 * 1000);
            if (reminderAt > new Date()) {
              const reminderSubject = "Reminder: your Professor of Practice appointment is tomorrow";
              const reminderText = `Hello ${studentName},\n\nThis is a reminder that your Professor of Practice appointment is scheduled for ${date} at ${timeSlot}.\n\nChatWithGP`;
              const reminderHtml = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#172033"><h2>Appointment reminder</h2><p>Hello ${escapeHtml(studentName)},</p><p>Your appointment with the Professor of Practice is scheduled for tomorrow.</p><p><strong>Date:</strong> ${escapeHtml(date)}<br/><strong>Time:</strong> ${escapeHtml(timeSlot)}</p><p>ChatWithGP</p></div>`;
              await tx.emailOutbox.create({ data: { requestId: id, eventType: "APPOINTMENT_REMINDER", recipient: request.user.email, subject: reminderSubject, html: reminderHtml, text: reminderText, nextAttemptAt: reminderAt } });
            }
          }
        }
        return updated;
      } else {
        // Reject request
        const rejected = await tx.appointmentRequest.update({
          where: { id },
          data: {
            status: "REJECTED",
            professorNote
          }
        });
        if (request.user.email) {
          const name = request.user.name || "there";
          const note = professorNote?.trim();
          const subject = "Update on your Professor of Practice appointment request";
          const text = [`Hello ${name},`, "", "Unfortunately, none of the time slots in your request could be confirmed.", note ? `Note from the professor: ${note}` : "", "Please submit a new request with other preferred times.", "", "ChatWithGP"].filter(Boolean).join("\n");
          const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#172033"><h2>Appointment request update</h2><p>Hello ${escapeHtml(name)},</p><p>Unfortunately, none of the time slots in your request could be confirmed.</p>${note ? `<p><strong>Note from the professor:</strong> ${escapeHtml(note)}</p>` : ""}<p>Please submit a new request with other preferred times.</p><p>ChatWithGP</p></div>`;
          await tx.emailOutbox.create({ data: { requestId: id, eventType: "REQUEST_NOT_CONFIRMED", recipient: request.user.email, subject, html, text } });
        }
        return rejected;
      }
    });

    return Response.json(updatedRequest);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal Server Error";
    const isExpectedConflict =
      message === "Selected time slot is no longer available" ||
      message === "Selected time slot was not requested by this student" ||
      message === "Selected time slot no longer exists";
    return Response.json(
      { error: message },
      { status: isExpectedConflict ? 409 : 500 }
    );
  }
}
