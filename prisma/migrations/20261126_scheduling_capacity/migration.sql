ALTER TABLE "Availability" ADD COLUMN "bookedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AppointmentRequest" ADD COLUMN "confirmedAvailabilityId" TEXT;

-- Existing BOOKED records were already treated as full single-person slots.
UPDATE "Availability" SET "bookedCount" = 3 WHERE "status" = 'BOOKED';

-- Earlier releases saved browser-local midnight as a UTC instant. Normalize
-- those date-only values to UTC midnight while retaining the intended day.
UPDATE "Availability"
SET "date" = date_trunc('day', "date" + INTERVAL '12 hours');
UPDATE "AppointmentRequest"
SET "confirmedDate" = date_trunc('day', "confirmedDate" + INTERVAL '12 hours')
WHERE "confirmedDate" IS NOT NULL;
