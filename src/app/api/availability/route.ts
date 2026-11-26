import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseCalendarDate, parseSlotRange } from "@/lib/scheduling";

export async function GET() {
  const session = await getServerSession(authOptions);
  
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const today = new Date().toISOString().slice(0, 10);
    const startOfToday = parseCalendarDate(today);

    const availability = await prisma.availability.findMany({
      where: {
        date: { gte: startOfToday }
      },
      orderBy: [
        { date: 'asc' },
        { timeSlot: 'asc' }
      ]
    });

    const capacity = await prisma.$queryRaw<{ id: string; bookedCount: number }[]>`
      SELECT "id", "bookedCount" FROM "Availability" WHERE "date" >= ${startOfToday}
    `;

    return Response.json(availability.map((slot) => ({
      ...slot,
      bookedCount: capacity.find((item) => item.id === slot.id)?.bookedCount ?? 0,
    })));
  } catch (error) {
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  
  if (!session?.user || session.user.role !== "PROFESSOR") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    
    // Support either structured slots array or simple dates array
    let slotsToCreate: { date: Date; timeSlot: string }[] = [];

    if (Array.isArray(body.slots)) {
      slotsToCreate = body.slots.map((s: { date: string; timeSlot?: string }) => ({
        date: parseCalendarDate(s.date),
        timeSlot: s.timeSlot?.trim() || "10:00 AM - 11:00 AM",
      }));
    } else if (Array.isArray(body.dates)) {
      const defaultTimeSlot = body.timeSlot?.trim() || "10:00 AM - 11:00 AM";
      slotsToCreate = body.dates.map((dateString: string) => ({
        date: parseCalendarDate(dateString),
        timeSlot: defaultTimeSlot,
      }));
    } else {
      return Response.json({ error: "Invalid slot data" }, { status: 400 });
    }

    if (slotsToCreate.length === 0) {
      return Response.json({ error: "No slots provided" }, { status: 400 });
    }

    // Bound bulk writes and reject malformed dates/oversized slot labels.
    if (slotsToCreate.length > 100) {
      return Response.json({ error: "You can publish at most 100 slots per request." }, { status: 400 });
    }
    if (slotsToCreate.some((slot) =>
      Number.isNaN(slot.date.getTime()) ||
      !slot.timeSlot ||
      slot.timeSlot.length > 80 ||
      !parseSlotRange(slot.timeSlot) ||
      (slot.timeSlot !== "09:00 AM - 10:00 AM" && slot.timeSlot !== "10:00 AM - 11:00 AM" &&
        slot.timeSlot !== "11:00 AM - 12:00 PM" && slot.timeSlot !== "02:00 PM - 03:00 PM" &&
        slot.timeSlot !== "03:00 PM - 04:00 PM" && slot.timeSlot !== "04:00 PM - 05:00 PM" &&
        (parseSlotRange(slot.timeSlot)!.end - parseSlotRange(slot.timeSlot)!.start > 20))
    )) {
      return Response.json({ error: "One or more slots contain invalid data." }, { status: 400 });
    }

    const created = await Promise.all(
      slotsToCreate.map(slot =>
        prisma.availability.create({
          data: {
            date: slot.date,
            timeSlot: slot.timeSlot,
            professorId: session.user.id,
            status: "AVAILABLE",
          }
        })
      )
    );

    return Response.json(created);
  } catch (error) {
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
